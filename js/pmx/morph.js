/**
 * 变形控制器。
 *
 * 官方 MMDLoader 只把「顶点变形」交给 GPU，UV / 材质 / 骨骼变形都是 TODO。
 * 这里统一接管：
 *   - 组变形、翻转变形：按比值递归展开成最终权重；
 *   - 前 8 个顶点变形：写 mesh.morphTargetInfluences（GPU，相对增量）；
 *   - 其余顶点变形：直接重算 position 属性（CPU，只有真的用到时才动）；
 *   - UV 变形：重算 uv 属性（这是 MMDLoader 一直没做的）；
 *   - 材质变形：色 / 透明度 / 描边色与粗细 / 贴图与球面系数；
 *   - 骨骼变形：位置偏移与旋转偏移。
 *
 * 权重来源有两路：VMD 变形帧（按当前时间采样）和面板手动滑块。
 */

import { Color, Quaternion } from 'three';

const IDENTITY_Q = new Quaternion( 0, 0, 0, 1 );
const MAX_GROUP_DEPTH = 6;

function clamp01( v ) {

	return v < 0 ? 0 : ( v > 1 ? 1 : v );

}

export class MorphController {

	constructor( mesh, model, morphInfo ) {

		this.mesh = mesh;
		this.model = model;
		this.info = morphInfo;
		this.morphCount = model.morphs.length;

		this.effective = new Float32Array( this.morphCount );
		this.manual = new Float32Array( this.morphCount );
		this.channels = new Map(); // morphIndex -> { times: Float32Array, weights: Float32Array }

		this.uvBase = new Float32Array( mesh.geometry.getAttribute( 'uv' ).array );
		this.uvDirty = false;

		this.poseBase = null; // 骨骼变形用的基线
		this.appliedBones = [];

		this._materialBase = null;
		this._matDirty = true;
		this._materialRestored = true;

		this._tmpQuat = new Quaternion();
		this._tmpQuat2 = new Quaternion();

		this.activeUv = false;
		this.activeCpu = false;
		this.activeMaterial = false;

	}

	// ── 权重来源 ────────────────────────────────────────────

	setVmd( vmd ) {

		this.channels.clear();

		if ( ! vmd || ! vmd.morphs ) return;

		const buckets = new Map();

		for ( let i = 0; i < vmd.morphs.length; i ++ ) {

			const frame = vmd.morphs[ i ];
			const index = this.info.nameToIndex[ frame.morphName ];

			if ( index === undefined ) continue;

			if ( ! buckets.has( index ) ) buckets.set( index, [] );
			buckets.get( index ).push( frame );

		}

		for ( const entry of buckets ) {

			const index = entry[ 0 ];
			const frames = entry[ 1 ].slice().sort( ( a, b ) => a.frameNum - b.frameNum );

			const times = new Float32Array( frames.length );
			const weights = new Float32Array( frames.length );

			for ( let i = 0; i < frames.length; i ++ ) {

				times[ i ] = frames[ i ].frameNum / 30;
				weights[ i ] = frames[ i ].weight;

			}

			this.channels.set( index, { times, weights } );

		}

	}

	setManualWeight( name, value ) {

		const index = this.info.nameToIndex[ name ];
		if ( index === undefined ) return;
		this.manual[ index ] = value;
		this._matDirty = true;

	}

	resetManual() {

		this.manual.fill( 0 );
		this._matDirty = true;

	}

	/** 模型自带表情（用于面板列表） */
	getMorphNames() {

		return this.model.morphs.map( ( m ) => m.name );

	}

	// ── 每帧 ───────────────────────────────────────────────

	/** 在骨骼姿态被写入之前调用：撤掉上一帧的骨骼变形偏移 */
	beginFrame() {

		for ( let i = 0; i < this.appliedBones.length; i ++ ) {

			const entry = this.appliedBones[ i ];
			const base = this.poseBase[ entry.boneIndex ];

			entry.bone.position.fromArray( base.position );
			entry.bone.quaternion.fromArray( base.quaternion );

		}

		this.appliedBones.length = 0;

	}

	_ensurePoseBase() {

		const bones = this.mesh.skeleton.bones;

		if ( this.poseBase && this.poseBase.length === bones.length ) return this.poseBase;

		this.poseBase = bones.map( ( bone ) => ( {
			position: bone.position.toArray(),
			quaternion: bone.quaternion.toArray()
		} ) );

		return this.poseBase;

	}

	/**
	 * 在骨骼姿态（动画 / IK / 物理）都算完之后调用。
	 * @param {number} time 当前时间（秒）
	 */
	update( time ) {

		this._computeEffective( time );

		const eff = this.effective;

		// ── GPU 顶点变形 ──
		const influences = this.mesh.morphTargetInfluences;
		if ( influences ) {

			for ( let i = 0; i < this.info.gpuMorphIndices.length; i ++ ) {

				influences[ i ] = eff[ this.info.gpuMorphIndices[ i ] ];

			}

		}

		// ── CPU 顶点变形 ──
		this._applyCpuPositions();

		// ── UV 变形 ──
		this._applyUv();

		// ── 材质变形 ──
		this._applyMaterials();

		// ── 骨骼变形 ──
		this._applyBoneMorphs();

	}

	_computeEffective( time ) {

		const eff = this.effective;

		eff.fill( 0 );

		// 1) 直接权重：VMD 通道，手动滑块优先覆盖（非 0 即接管）
		for ( const entry of this.channels ) {

			const index = entry[ 0 ];
			const channel = entry[ 1 ];
			eff[ index ] = this._sample( channel, time );

		}

		for ( let i = 0; i < this.morphCount; i ++ ) {

			if ( this.manual[ i ] !== 0 ) eff[ i ] = this.manual[ i ];

		}

		// 2) 组 / 翻转变形展开
		const direct = new Float32Array( eff );

		for ( let i = 0; i < this.morphCount; i ++ ) {

			if ( direct[ i ] === 0 ) continue;

			const morph = this.model.morphs[ i ];

			if ( morph.type === 0 || morph.type === 9 ) {

				eff[ i ] = 0;
				this._expand( i, direct[ i ], 0, eff );

			}

		}

		for ( let i = 0; i < this.morphCount; i ++ ) eff[ i ] = clamp01( eff[ i ] );

	}

	_expand( morphIndex, weight, depth, out ) {

		if ( depth > MAX_GROUP_DEPTH ) return;

		const morph = this.model.morphs[ morphIndex ];

		if ( morph.type === 0 || morph.type === 9 ) {

			for ( let i = 0; i < morph.elements.length; i ++ ) {

				const e = morph.elements[ i ];
				if ( e.index === morphIndex ) continue;
				this._expand( e.index, weight * e.ratio, depth + 1, out );

			}

		} else {

			out[ morphIndex ] += weight;

		}

	}

	_sample( channel, time ) {

		const times = channel.times;
		const values = channel.weights;
		const n = times.length;

		if ( n === 0 ) return 0;
		if ( time <= times[ 0 ] ) return values[ 0 ];
		if ( time >= times[ n - 1 ] ) return values[ n - 1 ];

		let lo = 0;
		let hi = n - 1;

		while ( hi - lo > 1 ) {

			const mid = ( lo + hi ) >> 1;
			if ( times[ mid ] <= time ) lo = mid; else hi = mid;

		}

		const t0 = times[ lo ];
		const t1 = times[ hi ];
		const k = t1 === t0 ? 0 : ( time - t0 ) / ( t1 - t0 );

		return values[ lo ] + ( values[ hi ] - values[ lo ] ) * k;

	}

	// ── CPU 顶点变形 ────────────────────────────────────────

	_applyCpuPositions() {

		const cpu = this.info.cpuMorphs;
		if ( cpu.length === 0 ) return;

		let any = false;
		let sum = 0;

		for ( let i = 0; i < cpu.length; i ++ ) {

			const w = this.effective[ cpu[ i ].index ];
			if ( w !== 0 ) {

				any = true;
				sum += w;

			}

		}

		const attribute = this.mesh.geometry.getAttribute( 'position' );
		const base = this.info.basePositions;
		const out = attribute.array;

		if ( ! any ) {

			if ( this.activeCpu ) {

				for ( let i = 0; i < out.length; i ++ ) out[ i ] = base[ i ];
				attribute.needsUpdate = true;
				this.activeCpu = false;

			}

			return;

		}

		for ( let i = 0; i < out.length; i ++ ) out[ i ] = base[ i ];

		for ( let i = 0; i < cpu.length; i ++ ) {

			const w = this.effective[ cpu[ i ].index ];
			if ( w === 0 ) continue;

			const delta = cpu[ i ].delta;

			for ( let j = 0; j < out.length; j ++ ) out[ j ] += delta[ j ] * w;

		}

		attribute.needsUpdate = true;
		this.activeCpu = true;

	}

	// ── UV 变形 ────────────────────────────────────────────

	_applyUv() {

		const morphs = this.info.uvMorphs;
		if ( morphs.length === 0 ) return;

		let any = false;

		for ( let i = 0; i < morphs.length; i ++ ) {

			if ( this.effective[ morphs[ i ].index ] !== 0 ) {

				any = true;
				break;

			}

		}

		const attribute = this.mesh.geometry.getAttribute( 'uv' );
		const base = this.uvBase;
		const out = attribute.array;

		if ( ! any ) {

			if ( this.activeUv ) {

				out.set( base );
				attribute.needsUpdate = true;
				this.activeUv = false;

			}

			return;

		}

		out.set( base );

		for ( let i = 0; i < morphs.length; i ++ ) {

			const morph = morphs[ i ];
			if ( morph.channel !== 0 ) continue; // 附加 UV 通道无处可放，跳过

			const w = this.effective[ morph.index ];
			if ( w === 0 ) continue;

			const elements = morph.elements;

			for ( let j = 0; j < elements.length; j ++ ) {

				const e = elements[ j ];
				const o = e.index * 2;

				out[ o + 0 ] += e.uv[ 0 ] * w;
				out[ o + 1 ] += e.uv[ 1 ] * w;

			}

		}

		attribute.needsUpdate = true;
		this.activeUv = true;

	}

	// ── 材质变形 ───────────────────────────────────────────

	_snapshotMaterials() {

		const materials = this.mesh.material;
		this._materialBase = materials.map( ( material ) => ( {
			color: material.color.clone(),
			opacity: material.opacity,
			edgeColor: material.userData.outlineParameters
				? new Color( material.userData.outlineParameters.color )
				: null,
			edgeThickness: material.userData.outlineParameters ? material.userData.outlineParameters.thickness : 0,
			edgeVisible: material.userData.outlineParameters ? material.userData.outlineParameters.visible : false
		} ) );

	}

	_restoreMaterials() {

		if ( ! this._materialBase ) return;

		const materials = this.mesh.material;
		const base = this._materialBase;

		for ( let i = 0; i < materials.length; i ++ ) {

			const material = materials[ i ];
			const b = base[ i ];
			if ( ! b ) continue;

			material.color.copy( b.color );
			material.opacity = b.opacity;

			if ( b.edgeColor && material.userData.outlineParameters ) {

				const params = material.userData.outlineParameters;
				params.color.copy( b.edgeColor );
				params.thickness = b.edgeThickness;
				params.visible = b.edgeVisible;

			}

		}

	}

	_applyMaterials() {

		const morphs = this.info.materialMorphs;
		if ( morphs.length === 0 ) return;

		let any = false;
		let pending = this._matDirty;

		for ( let i = 0; i < morphs.length; i ++ ) {

			if ( this.effective[ morphs[ i ].index ] !== 0 ) {

				any = true;
				break;

			}

		}

		// 常规帧（没变形、没手动改动）直接跳过
		if ( ! any && ! pending && ! this.activeMaterial && ! this._materialRestored ) return;

		if ( ! this._materialBase ) this._snapshotMaterials();

		// 每帧都从原值重算，避免上色叠乘累积
		this._restoreMaterials();
		this._materialRestored = ! any;

		if ( ! any ) {

			this.activeMaterial = false;
			this._matDirty = false;
			return;

		}

		const materials = this.mesh.material;
		const clamp01 = ( v ) => ( v < 0 ? 0 : ( v > 1 ? 1 : v ) );

		for ( let j = 0; j < morphs.length; j ++ ) {

			const morph = morphs[ j ];
			const w = this.effective[ morph.index ];
			if ( w === 0 ) continue;

			for ( let k = 0; k < morph.elements.length; k ++ ) {

				const e = morph.elements[ k ];
				const material = materials[ e.index ];
				if ( ! material || ! material.userData.outlineParameters ) continue;

				const add = e.operation === 1;
				// 乘算：v = cur * (1 + (delta - 1) * w)；加算：v = cur + delta * w
				const mix = ( cur, delta ) => add ? cur + delta * w : cur * ( 1 + ( delta - 1 ) * w );

				const color = material.color;
				color.setRGB(
					clamp01( mix( color.r, e.diffuse[ 0 ] ) ),
					clamp01( mix( color.g, e.diffuse[ 1 ] ) ),
					clamp01( mix( color.b, e.diffuse[ 2 ] ) )
				);

				material.opacity = clamp01( mix( material.opacity, e.diffuse[ 3 ] ) );

				const params = material.userData.outlineParameters;
				params.color.setRGB(
					clamp01( mix( params.color.r, e.edgeColor[ 0 ] ) ),
					clamp01( mix( params.color.g, e.edgeColor[ 1 ] ) ),
					clamp01( mix( params.color.b, e.edgeColor[ 2 ] ) )
				);

				params.alpha = clamp01( mix( params.alpha, e.edgeColor[ 3 ] ) );
				params.thickness = Math.max( 0, params.thickness * ( 1 + ( e.edgeSize - 1 ) * w ) );
				params.visible = params.thickness > 0.0001;

			}

		}

		this.activeMaterial = true;
		this._matDirty = false;

	}

	// ── 骨骼变形 ───────────────────────────────────────────

	_applyBoneMorphs() {

		const morphs = this.info.boneMorphs;
		if ( morphs.length === 0 ) return;

		const base = this._ensurePoseBase();
		const bones = this.mesh.skeleton.bones;

		for ( let i = 0; i < morphs.length; i ++ ) {

			const morph = morphs[ i ];
			const w = this.effective[ morph.index ];
			if ( w === 0 ) continue;

			for ( let j = 0; j < morph.elements.length; j ++ ) {

				const e = morph.elements[ j ];
				const bone = bones[ e.index ];
				if ( ! bone ) continue;

				bone.position.x += e.position[ 0 ] * w;
				bone.position.y += e.position[ 1 ] * w;
				bone.position.z += e.position[ 2 ] * w;

				// 旋转按球面插值叠加：q = base * slerp(identity, delta, w)
				this._tmpQuat.set( e.rotation[ 0 ], e.rotation[ 1 ], e.rotation[ 2 ], e.rotation[ 3 ] );
				this._tmpQuat2.copy( IDENTITY_Q ).slerp( this._tmpQuat, w );
				bone.quaternion.multiply( this._tmpQuat2 ).normalize();

				this.appliedBones.push( { boneIndex: e.index, bone } );

			}

		}

	}

}
