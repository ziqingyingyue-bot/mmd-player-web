/**
 * VMD → AnimationClip。
 *
 * MMD 的关键帧曲线是三次贝塞尔：控制点存在每帧 64 字节的插值区里，
 * 每个通道（X/Y/Z 位置、旋转）各一组 [x1, x2, y1, y2]。
 * three 默认线性插值会把动作削平，所以这里给轨道塞一个自定义 Interpolant。
 *
 * 变形（表情）不走轨道：MorphController 自己按时间采样，
 * 因为组变形 / UV / 材质 / 骨骼变形都要在同一处合成。
 */

import {
	AnimationClip,
	Euler,
	Interpolant,
	NumberKeyframeTrack,
	Quaternion,
	QuaternionKeyframeTrack,
	Vector3,
	VectorKeyframeTrack
} from 'three';

export const FPS = 30;

/** 三次贝塞尔插值：二分求解 x，再算 y（与 MMD 官方播放器一致） */
export class CubicBezierInterpolation extends Interpolant {

	constructor( parameterPositions, sampleValues, sampleSize, resultBuffer, params ) {

		super( parameterPositions, sampleValues, sampleSize, resultBuffer );

		this.interpolationParams = params;

	}

	interpolate_( i1, t0, t, t1 ) {

		const result = this.resultBuffer;
		const values = this.sampleValues;
		const stride = this.valueSize;
		const params = this.interpolationParams;

		const offset1 = i1 * stride;
		const offset0 = offset1 - stride;

		// 相邻两帧只差 1 帧（30fps）时不插值，这是 MMD 的约定
		const weight1 = ( ( t1 - t0 ) < 1 / 30 * 1.5 ) ? 0.0 : ( t - t0 ) / ( t1 - t0 );

		if ( stride === 4 ) {

			const ratio = this._calculate(
				params[ i1 * 4 + 0 ], params[ i1 * 4 + 1 ],
				params[ i1 * 4 + 2 ], params[ i1 * 4 + 3 ],
				weight1
			);

			Quaternion.slerpFlat( result, 0, values, offset0, values, offset1, ratio );

		} else if ( stride === 3 ) {

			for ( let i = 0; i !== stride; i ++ ) {

				const ratio = this._calculate(
					params[ i1 * 12 + i * 4 + 0 ], params[ i1 * 12 + i * 4 + 1 ],
					params[ i1 * 12 + i * 4 + 2 ], params[ i1 * 12 + i * 4 + 3 ],
					weight1
				);

				result[ i ] = values[ offset0 + i ] * ( 1 - ratio ) + values[ offset1 + i ] * ratio;

			}

		} else {

			const ratio = this._calculate(
				params[ i1 * 4 + 0 ], params[ i1 * 4 + 1 ],
				params[ i1 * 4 + 2 ], params[ i1 * 4 + 3 ],
				weight1
			);

			result[ 0 ] = values[ offset0 ] * ( 1 - ratio ) + values[ offset1 ] * ratio;

		}

		return result;

	}

	_calculate( x1, x2, y1, y2, x ) {

		let c = 0.5;
		let t = c;
		let s = 1.0 - t;

		const loop = 15;
		const eps = 1e-5;

		let sst3, stt3, ttt;

		for ( let i = 0; i < loop; i ++ ) {

			sst3 = 3.0 * s * s * t;
			stt3 = 3.0 * s * t * t;
			ttt = t * t * t;

			const ft = ( sst3 * x1 ) + ( stt3 * x2 ) + ( ttt ) - x;

			if ( Math.abs( ft ) < eps ) break;

			c /= 2.0;
			t += ( ft < 0 ) ? c : - c;
			s = 1.0 - t;

		}

		return ( sst3 * y1 ) + ( stt3 * y2 ) + ttt;

	}

}

// vmd.js 已经把 64 字节插值块解码成「通道优先」的布局：通道 j 占 j*4 起的 4 个数
// [ x1, x2, y1, y2 ]，且已除以 127。这里只做拷贝。
function pushBoneInterpolation( array, interpolation, channel ) {

	const base = channel * 4;

	array.push( interpolation[ base + 0 ] ); // x1
	array.push( interpolation[ base + 1 ] ); // x2
	array.push( interpolation[ base + 2 ] ); // y1
	array.push( interpolation[ base + 3 ] ); // y2

}

// 相机插值块同样已在 vmd.js 里解码成 6 个通道 × 4 个数（已除 127）
function pushCameraInterpolation( array, interpolation, channel ) {

	const base = channel * 4;

	array.push( interpolation[ base + 0 ] || 0 ); // x1
	array.push( interpolation[ base + 1 ] || 0 ); // x2
	array.push( interpolation[ base + 2 ] || 0 ); // y1
	array.push( interpolation[ base + 3 ] || 0 ); // y2

}

function isLinear( params ) {

	for ( let i = 0; i < params.length; i ++ ) {

		if ( params[ i ] !== 0 ) return false;

	}

	return true;

}

function createTrack( name, TrackType, times, values, params ) {

	const track = new TrackType( name, times, values );

	if ( isLinear( params ) ) return track; // 全零控制点就是线性

	track.createInterpolant = function ( result ) {

		return new CubicBezierInterpolation( this.times, this.values, this.getValueSize(), result, params );

	};

	return track;

}

/**
 * 骨骼动画轨道。
 *
 * @param {Object} vmd 解析结果
 * @param {Array} bones 骨骼表（geometry.userData.MMD.bones：name / pos 相对父骨骼）
 */
export function buildBoneAnimation( vmd, bones ) {

	if ( ! vmd || ! vmd.motions || vmd.motions.length === 0 ) return null;

	const nameSet = new Set();
	const basePos = new Map();

	for ( let i = 0; i < bones.length; i ++ ) {

		nameSet.add( bones[ i ].name );
		basePos.set( bones[ i ].name, bones[ i ].pos );

	}

	const buckets = new Map();

	for ( let i = 0; i < vmd.motions.length; i ++ ) {

		const motion = vmd.motions[ i ];
		if ( ! nameSet.has( motion.boneName ) ) continue;

		if ( ! buckets.has( motion.boneName ) ) buckets.set( motion.boneName, [] );
		buckets.get( motion.boneName ).push( motion );

	}

	const tracks = [];

	for ( const entry of buckets ) {

		const name = entry[ 0 ];
		const list = entry[ 1 ].sort( ( a, b ) => a.frameNum - b.frameNum );
		const base = basePos.get( name );

		const times = [];
		const positions = [];
		const rotations = [];
		const pParams = [];
		const rParams = [];

		for ( let i = 0; i < list.length; i ++ ) {

			const motion = list[ i ];

			times.push( motion.frameNum / FPS );

			positions.push( base[ 0 ] + motion.position[ 0 ] );
			positions.push( base[ 1 ] + motion.position[ 1 ] );
			positions.push( base[ 2 ] + motion.position[ 2 ] );

			rotations.push( motion.rotation[ 0 ], motion.rotation[ 1 ], motion.rotation[ 2 ], motion.rotation[ 3 ] );

			for ( let j = 0; j < 3; j ++ ) pushBoneInterpolation( pParams, motion.interpolation, j );

			pushBoneInterpolation( rParams, motion.interpolation, 3 );

		}

		const target = '.bones[' + name + ']';

		tracks.push( createTrack( target + '.position', VectorKeyframeTrack, times, positions, pParams ) );
		tracks.push( createTrack( target + '.quaternion', QuaternionKeyframeTrack, times, rotations, rParams ) );

	}

	if ( tracks.length === 0 ) return null;

	return new AnimationClip( vmd.modelName || 'motion', - 1, tracks );

}

/**
 * 相机动画。轨道目标名固定为 'target'，与 MMDAnimationHelper 的 cameraTarget 对齐。
 */
export function buildCameraAnimation( vmd ) {

	if ( ! vmd || ! vmd.cameras || vmd.cameras.length === 0 ) return null;

	const cameras = vmd.cameras.slice().sort( ( a, b ) => a.frameNum - b.frameNum );

	const times = [];
	const centers = [];
	const positions = [];
	const rotations = [];
	const fovs = [];

	const cParams = [];
	const pParams = [];
	const rParams = [];
	const fParams = [];

	const position = new Vector3();
	const center = new Vector3();
	const quaternion = new Quaternion();
	const euler = new Euler();

	for ( let i = 0; i < cameras.length; i ++ ) {

		const camera = cameras[ i ];
		const rot = camera.rotation;

		times.push( camera.frameNum / FPS );

		position.set( 0, 0, - camera.distance );
		center.set( camera.target[ 0 ], camera.target[ 1 ], camera.target[ 2 ] );

		euler.set( - rot[ 0 ], - rot[ 1 ], - rot[ 2 ] );
		quaternion.setFromEuler( euler );

		position.add( center );
		position.applyQuaternion( quaternion );

		centers.push( center.x, center.y, center.z );
		positions.push( position.x, position.y, position.z );
		rotations.push( quaternion.x, quaternion.y, quaternion.z, quaternion.w );
		fovs.push( camera.fov );

		const interp = camera.interpolation || [];

		for ( let j = 0; j < 3; j ++ ) pushCameraInterpolation( cParams, interp, j );

		pushCameraInterpolation( rParams, interp, 3 );

		// 位移三轴共用同一组控制点
		for ( let j = 0; j < 3; j ++ ) pushCameraInterpolation( pParams, interp, 4 );

		pushCameraInterpolation( fParams, interp, 5 );

	}

	const tracks = [
		createTrack( 'target.position', VectorKeyframeTrack, times, centers, cParams ),
		createTrack( '.quaternion', QuaternionKeyframeTrack, times, rotations, rParams ),
		createTrack( '.position', VectorKeyframeTrack, times, positions, pParams ),
		createTrack( '.fov', NumberKeyframeTrack, times, fovs, fParams )
	];

	return new AnimationClip( vmd.modelName || 'camera', - 1, tracks );

}
