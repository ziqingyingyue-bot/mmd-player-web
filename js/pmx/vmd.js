/**
 * VMD 解析器。
 *
 * 骨骼帧、变形帧、相机帧、灯光帧、IK 开关、阴影帧，全部按原样读出来。
 * 插值曲线统一整理成每个通道 4 个数： [ x1, x2, y1, y2 ]，已除以 127。
 */

import { ByteReader, cstr, shiftJis, utf8 } from './reader.js';

const FPS = 30;

/** 把 64 字节骨骼插值块拆成 4 个通道 */
function decodeBoneInterpolation( bytes ) {

	const out = new Float32Array( 16 );

	for ( let j = 0; j < 4; j ++ ) {

		out[ j * 4 + 0 ] = bytes[ j ] / 127; // x1
		out[ j * 4 + 1 ] = bytes[ j + 8 ] / 127; // x2
		out[ j * 4 + 2 ] = bytes[ j + 4 ] / 127; // y1
		out[ j * 4 + 3 ] = bytes[ j + 12 ] / 127; // y2

	}

	return out;

}

/** 24 字节相机插值块：6 个通道，每通道 4 个连续字节 */
function decodeCameraInterpolation( bytes ) {

	const out = new Float32Array( 24 );

	for ( let c = 0; c < 6; c ++ ) {

		out[ c * 4 + 0 ] = bytes[ c * 4 + 0 ] / 127; // x1
		out[ c * 4 + 1 ] = bytes[ c * 4 + 1 ] / 127; // x2
		out[ c * 4 + 2 ] = bytes[ c * 4 + 2 ] / 127; // y1
		out[ c * 4 + 3 ] = bytes[ c * 4 + 3 ] / 127; // y2

	}

	return out;

}

export function parseVmd( source ) {

	const r = new ByteReader( source );

	const signature = cstr( utf8, r.take( 30 ) );

	if ( signature.indexOf( 'Vocaloid Motion Data' ) !== 0 ) {

		throw new Error( '不是 VMD 文件（签名 "' + signature + '"）' );

	}

	const isV2 = signature.indexOf( '0002' ) > 0;
	const modelName = cstr( shiftJis, r.take( isV2 ? 20 : 10 ) );

	// ── 骨骼帧 ─────────────────────────────────────────────
	const motionCount = r.u32();
	const motions = new Array( motionCount );

	for ( let i = 0; i < motionCount; i ++ ) {

		const boneName = cstr( shiftJis, r.take( 15 ) );
		const frameNum = r.u32();
		const position = r.vec3();
		const rotation = r.vec4(); // x, y, z, w
		const interpolation = decodeBoneInterpolation( r.take( 64 ) );

		motions[ i ] = { boneName, frameNum, position, rotation, interpolation };

	}

	// ── 变形帧 ─────────────────────────────────────────────
	const morphCount = r.u32();
	const morphs = new Array( morphCount );

	for ( let i = 0; i < morphCount; i ++ ) {

		const morphName = cstr( shiftJis, r.take( 15 ) );
		const frameNum = r.u32();
		const weight = r.f32();

		morphs[ i ] = { morphName, frameNum, weight };

	}

	// ── 相机帧 ─────────────────────────────────────────────
	let cameraCount = 0;
	const cameras = [];

	if ( r.remaining >= 4 ) cameraCount = r.u32();

	for ( let i = 0; i < cameraCount && r.remaining >= 61; i ++ ) {

		const frameNum = r.u32();
		const distance = r.f32();
		const target = r.vec3();
		const rotation = r.vec3();
		const interpolation = decodeCameraInterpolation( r.take( 24 ) );
		const fov = r.u32();
		const perspective = r.u8() === 1;

		cameras[ i ] = { frameNum, distance, target, rotation, interpolation, fov, perspective };

	}

	// ── 灯光帧 ─────────────────────────────────────────────
	let lightCount = 0;
	const lights = [];

	if ( r.remaining >= 4 ) lightCount = r.u32();

	for ( let i = 0; i < lightCount && r.remaining >= 28; i ++ ) {

		lights[ i ] = {
			frameNum: r.u32(),
			color: r.vec3(),
			position: r.vec3()
		};

	}

	// ── 阴影帧 ─────────────────────────────────────────────
	let shadowCount = 0;
	const shadows = [];

	if ( r.remaining >= 4 ) shadowCount = r.u32();

	for ( let i = 0; i < shadowCount && r.remaining >= 9; i ++ ) {

		shadows[ i ] = {
			frameNum: r.u32(),
			mode: r.u8(),
			distance: r.f32()
		};

	}

	// ── IK 开关帧（部分版本才有）───────────────────────────
	let ikFrameCount = 0;
	const ikFrames = [];

	if ( r.remaining >= 4 ) ikFrameCount = r.u32();

	for ( let i = 0; i < ikFrameCount && r.remaining >= 9; i ++ ) {

		const frameNum = r.u32();
		const visible = r.u8() === 1;
		const count = r.u32();
		const states = [];

		for ( let j = 0; j < count && r.remaining >= 21; j ++ ) {

			states.push( {
				name: cstr( shiftJis, r.take( 20 ) ),
				enabled: r.u8() === 1
			} );

		}

		ikFrames[ i ] = { frameNum, visible, states };

	}

	const maxFrame = motions.reduce( ( m, f ) => Math.max( m, f.frameNum ), 0 );
	const maxMorphFrame = morphs.reduce( ( m, f ) => Math.max( m, f.frameNum ), 0 );
	const duration = Math.max( maxFrame, maxMorphFrame ) / FPS;

	// 左手 → 右手（与 pmx.js 的 toRightHand 同一套规则）
	for ( let i = 0; i < motions.length; i ++ ) {

		const m = motions[ i ];
		m.position[ 2 ] = - m.position[ 2 ];
		m.rotation[ 0 ] = - m.rotation[ 0 ];
		m.rotation[ 1 ] = - m.rotation[ 1 ];

	}

	for ( let i = 0; i < cameras.length; i ++ ) {

		const c = cameras[ i ];
		c.target[ 2 ] = - c.target[ 2 ];
		c.rotation[ 0 ] = - c.rotation[ 0 ];
		c.rotation[ 1 ] = - c.rotation[ 1 ];

	}

	return {
		format: 'vmd',
		modelName,
		duration,
		metadata: {
			motionCount,
			morphCount,
			cameraCount,
			lightCount,
			shadowCount,
			ikFrameCount
		},
		motions,
		morphs,
		cameras,
		lights,
		shadows,
		ikFrames
	};

}

export { FPS };
