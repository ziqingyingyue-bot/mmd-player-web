/**
 * 由解析结果构建 BufferGeometry。
 *
 * 相比官方 MMDLoader 多做三件事：
 *  1. SDEF 顶点生成 aSdefC / aSdefR / aSdefW 三个额外属性（配合 sdef.js 的着色器补丁）；
 *  2. 变形目标是「相对增量」而不是「绝对坐标」，因此可以和不走 GPU 的那部分变形共存；
 *  3. 变形数据分成 GPU 通道（前 8 个有顶点数据的）与 CPU 通道（其余），
 *     UV / 材质 / 骨骼变形全部留给 MorphController 处理。
 */

import {
	BufferGeometry,
	Float32BufferAttribute,
	Uint16BufferAttribute,
	Vector3,
	Uint32BufferAttribute
} from 'three';

import { DEFORM, MORPH, BONE_FLAG } from './pmx.js';

/** GPU morph target 上限（r130 的 glsl 只声明了 morphTarget0..7） */
export const MAX_GPU_MORPHS = 8;

export function buildGeometry( model ) {

	const vc = model.metadata.vertexCount;
	const geometry = new BufferGeometry();

	const positions = new Float32Array( vc * 3 );
	const normals = new Float32Array( vc * 3 );
	const uvs = new Float32Array( vc * 2 );
	const skinIndices = new Uint16Array( vc * 4 );
	const skinWeights = new Float32Array( vc * 4 );

	const sdefC = new Float32Array( vc * 3 );
	const sdefR = new Float32Array( vc * 3 );
	const sdefW = new Float32Array( vc );

	let hasSdef = false;
	let hasWeights = 0;

	for ( let i = 0; i < vc; i ++ ) {

		const v = model.vertices[ i ];

		positions[ i * 3 + 0 ] = v.position[ 0 ];
		positions[ i * 3 + 1 ] = v.position[ 1 ];
		positions[ i * 3 + 2 ] = v.position[ 2 ];

		normals[ i * 3 + 0 ] = v.normal[ 0 ];
		normals[ i * 3 + 1 ] = v.normal[ 1 ];
		normals[ i * 3 + 2 ] = v.normal[ 2 ];

		uvs[ i * 2 + 0 ] = v.uv[ 0 ];
		uvs[ i * 2 + 1 ] = v.uv[ 1 ];

		const weights = v.boneWeights;

		skinIndices[ i * 4 + 0 ] = Math.max( 0, v.boneIndices[ 0 ] );
		skinIndices[ i * 4 + 1 ] = Math.max( 0, v.boneIndices[ 1 ] );
		skinIndices[ i * 4 + 2 ] = Math.max( 0, v.boneIndices[ 2 ] );
		skinIndices[ i * 4 + 3 ] = Math.max( 0, v.boneIndices[ 3 ] );

		if ( v.deformType === DEFORM.BDEF1 ) {

			skinWeights[ i * 4 ] = 1;

		} else {

			skinWeights[ i * 4 + 0 ] = weights[ 0 ];
			skinWeights[ i * 4 + 1 ] = weights[ 1 ];
			skinWeights[ i * 4 + 2 ] = weights[ 2 ];
			skinWeights[ i * 4 + 3 ] = weights[ 3 ];

		}

		if ( v.deformType === DEFORM.SDEF ) {

			hasSdef = true;
			hasWeights ++;

			// C 用绑定姿势下两根骨骼的世界位置加权求出（比文件里的 C 更稳），
			// R = 顶点 - C，着色器里由两根骨骼的旋转分别转动后加权，绑定姿势下可还原顶点。
			const b0 = model.bones[ v.boneIndices[ 0 ] ];
			const b1 = model.bones[ v.boneIndices[ 1 ] ];
			const w0 = weights[ 0 ];
			const w1 = weights[ 1 ];

			const cx = b0.position[ 0 ] * w0 + b1.position[ 0 ] * w1;
			const cy = b0.position[ 1 ] * w0 + b1.position[ 1 ] * w1;
			const cz = b0.position[ 2 ] * w0 + b1.position[ 2 ] * w1;

			sdefC[ i * 3 + 0 ] = cx;
			sdefC[ i * 3 + 1 ] = cy;
			sdefC[ i * 3 + 2 ] = cz;

			sdefR[ i * 3 + 0 ] = v.position[ 0 ] - cx;
			sdefR[ i * 3 + 1 ] = v.position[ 1 ] - cy;
			sdefR[ i * 3 + 2 ] = v.position[ 2 ] - cz;

			sdefW[ i ] = 1;

		}

	}

	geometry.setAttribute( 'position', new Float32BufferAttribute( positions, 3 ) );
	geometry.setAttribute( 'normal', new Float32BufferAttribute( normals, 3 ) );
	geometry.setAttribute( 'uv', new Float32BufferAttribute( uvs, 2 ) );
	geometry.setAttribute( 'skinIndex', new Uint16BufferAttribute( skinIndices, 4 ) );
	geometry.setAttribute( 'skinWeight', new Float32BufferAttribute( skinWeights, 4 ) );

	if ( hasSdef ) {

		geometry.setAttribute( 'aSdefC', new Float32BufferAttribute( sdefC, 3 ) );
		geometry.setAttribute( 'aSdefR', new Float32BufferAttribute( sdefR, 3 ) );
		geometry.setAttribute( 'aSdefW', new Float32BufferAttribute( sdefW, 1 ) );

	}

	geometry.setIndex( new Uint32BufferAttribute( model.indices, 1 ) );

	// ── 材质分组 ───────────────────────────────────────────
	let offset = 0;

	for ( let i = 0; i < model.materials.length; i ++ ) {

		const count = model.materials[ i ].surfaceCount;
		if ( count > 0 ) geometry.addGroup( offset, count, i );
		offset += count;

	}

	// ── 骨骼 ───────────────────────────────────────────────
	const bones = buildBones( model );
	geometry.bones = bones;

	// ── IK ────────────────────────────────────────────────
	const iks = buildIks( model );

	// ── 付与（grant）──────────────────────────────────────
	const grants = buildGrants( model, bones );

	// ── 变形 ───────────────────────────────────────────────
	const morphInfo = buildMorphs( model, geometry, positions );

	// ── 刚体 / 关节 ────────────────────────────────────────
	const rigidBodies = buildRigidBodies( model );
	const constraints = buildConstraints( model, rigidBodies );

	geometry.userData.MMD = {
		bones,
		iks,
		grants,
		rigidBodies,
		constraints,
		format: model.format
	};

	geometry.userData.pmx = {
		hasSdef,
		sdefVertexCount: hasWeights,
		morphInfo
	};

	geometry.computeBoundingSphere();
	geometry.computeBoundingBox();

	return { geometry, morphInfo };

}

function buildBones( model ) {

	const bones = new Array( model.metadata.boneCount );

	const boneTypeTable = {};

	for ( let i = 0; i < model.rigidBodies.length; i ++ ) {

		const rb = model.rigidBodies[ i ];
		if ( rb.boneIndex !== - 1 ) boneTypeTable[ rb.boneIndex ] = rb.type;

	}

	for ( let i = 0; i < bones.length; i ++ ) {

		const boneData = model.bones[ i ];

		const bone = {
			index: i,
			transformationClass: boneData.layer,
			parent: boneData.parentIndex,
			name: boneData.name,
			pos: boneData.position.slice( 0, 3 ),
			rotq: [ 0, 0, 0, 1 ],
			scl: [ 1, 1, 1 ],
			rigidBodyType: boneTypeTable[ i ] !== undefined ? boneTypeTable[ i ] : - 1
		};

		if ( bone.parent !== - 1 && model.bones[ bone.parent ] ) {

			const p = model.bones[ bone.parent ].position;
			bone.pos[ 0 ] -= p[ 0 ];
			bone.pos[ 1 ] -= p[ 1 ];
			bone.pos[ 2 ] -= p[ 2 ];

		} else {

			bone.parent = - 1;

		}

		bones[ i ] = bone;

	}

	return bones;

}

function buildIks( model ) {

	const iks = [];

	for ( let i = 0; i < model.metadata.boneCount; i ++ ) {

		const ik = model.bones[ i ].ik;
		if ( ik === undefined || ik === null ) continue;

		const param = {
			target: i,
			effector: ik.effector,
			iteration: ik.iteration,
			maxAngle: ik.maxAngle,
			links: []
		};

		for ( let j = 0; j < ik.links.length; j ++ ) {

			const src = ik.links[ j ];
			const link = { index: src.index, enabled: true };

			if ( src.angleLimitation === 1 && src.lower && src.upper ) {

				// PMX 的左右手坐标与 three 相反，X/Y 取反再交换上下限（与 MMDLoader 一致）
				const rotationMin = src.lower.slice();
				const rotationMax = src.upper.slice();

				const tmp1 = - rotationMax[ 0 ];
				const tmp2 = - rotationMax[ 1 ];

				rotationMax[ 0 ] = - rotationMin[ 0 ];
				rotationMax[ 1 ] = - rotationMin[ 1 ];
				rotationMin[ 0 ] = tmp1;
				rotationMin[ 1 ] = tmp2;

				link.rotationMin = new Vector3().fromArray( rotationMin );
				link.rotationMax = new Vector3().fromArray( rotationMax );

			}

			param.links.push( link );

		}

		iks.push( param );
		model.bones[ i ].ikParam = param;

	}

	return iks;

}

function buildGrants( model, bones ) {

	const grants = [];
	const entryMap = {};

	for ( let i = 0; i < model.metadata.boneCount; i ++ ) {

		const boneData = model.bones[ i ];
		const grant = boneData.grant;

		if ( ! grant ) continue;

		entryMap[ i ] = {
			parent: null,
			children: [],
			param: {
				index: i,
				parentIndex: grant.parentIndex,
				ratio: grant.ratio,
				isLocal: grant.isLocal,
				affectRotation: grant.affectRotation,
				affectPosition: grant.affectPosition,
				transformationClass: boneData.layer
			},
			visited: false
		};

	}

	const root = { parent: null, children: [], param: null, visited: false };

	for ( const key in entryMap ) {

		const entry = entryMap[ key ];
		const parent = entryMap[ entry.param.parentIndex ] || root;
		entry.parent = parent;
		parent.children.push( entry );

	}

	// 父级先行：付与用的是父骨骼「已付与过」的变换
	function traverse( entry ) {

		if ( entry.param ) {

			grants.push( entry.param );
			bones[ entry.param.index ].grant = entry.param;

		}

		entry.visited = true;

		for ( let i = 0; i < entry.children.length; i ++ ) {

			if ( ! entry.children[ i ].visited ) traverse( entry.children[ i ] );

		}

	}

	traverse( root );

	return grants;

}

// ── 变形 ────────────────────────────────────────────────────

function buildMorphs( model, geometry, basePositions ) {

	const vc = model.metadata.vertexCount;

	const nameToIndex = {};
	const positionNames = []; // 进 GPU 的
	const cpuPosition = []; // 进 CPU 的
	const uvMorphs = [];
	const materialMorphs = [];
	const boneMorphs = [];
	const groups = [];
	const flips = [];

	for ( let i = 0; i < model.morphs.length; i ++ ) {

		const morph = model.morphs[ i ];
		nameToIndex[ morph.name ] = i;

		switch ( morph.type ) {

			case MORPH.VERTEX:

				positionNames.push( morph.name );
				break;

			case MORPH.GROUP:

				groups.push( { index: i, name: morph.name, elements: morph.elements } );
				break;

			case MORPH.FLIP:

				flips.push( { index: i, name: morph.name, elements: morph.elements } );
				break;

			case MORPH.UV:
			case MORPH.UV1:
			case MORPH.UV2:
			case MORPH.UV3:
			case MORPH.UV4:

				uvMorphs.push( {
					index: i,
					name: morph.name,
					channel: morph.type - MORPH.UV, // 0 = 主 UV
					elements: morph.elements
				} );
				break;

			case MORPH.MATERIAL:

				materialMorphs.push( { index: i, name: morph.name, elements: morph.elements } );
				break;

			case MORPH.BONE:

				boneMorphs.push( { index: i, name: morph.name, elements: morph.elements } );
				break;

		}

	}

	// 组变形也占用 GPU 通道：把它涉及的顶点增量烘焙出来
	const deltas = new Map(); // morphIndex -> Float32Array | null

	function deltasOf( index, stack ) {

		if ( deltas.has( index ) ) return deltas.get( index );

		if ( stack.has( index ) || stack.size > 8 ) return null; // 防止组套组死循环

		stack.add( index );

		const morph = model.morphs[ index ];
		let out = null;

		if ( morph.type === MORPH.VERTEX ) {

			out = new Float32Array( vc * 3 );

			for ( let i = 0; i < morph.elements.length; i ++ ) {

				const e = morph.elements[ i ];
				const o = e.index * 3;

				out[ o + 0 ] += e.position[ 0 ];
				out[ o + 1 ] += e.position[ 1 ];
				out[ o + 2 ] += e.position[ 2 ];

			}

		} else if ( morph.type === MORPH.GROUP ) {

			out = new Float32Array( vc * 3 );

			for ( let i = 0; i < morph.elements.length; i ++ ) {

				const e = morph.elements[ i ];
				const childDelta = deltasOf( e.index, stack );
				if ( ! childDelta ) continue;

				for ( let j = 0; j < out.length; j ++ ) out[ j ] += childDelta[ j ] * e.ratio;

			}

		}

		stack.delete( index );
		deltas.set( index, out );

		return out;

	}

	// 候选：只有顶点变形进通道。
	// 组 / 翻转变形由 MorphController 展开成子变形权重，自身不占槽位，
	// 这样 8 个通道全留给真正的顶点增量。
	const candidates = [];

	for ( let i = 0; i < model.morphs.length; i ++ ) {

		if ( model.morphs[ i ].type === MORPH.VERTEX ) candidates.push( i );

	}

	const gpuIndices = [];
	const morphPositions = [];

	for ( let i = 0; i < candidates.length && gpuIndices.length < MAX_GPU_MORPHS; i ++ ) {

		const index = candidates[ i ];
		const delta = deltasOf( index, new Set() );

		if ( ! delta ) continue;

		let nonZero = false;

		for ( let j = 0; j < delta.length; j ++ ) {

			if ( delta[ j ] !== 0 ) {

				nonZero = true;
				break;

			}

		}

		if ( ! nonZero ) continue;

		gpuIndices.push( index );
		morphPositions.push( delta );

	}

	// 没进 GPU 的顶点变形走 CPU 通道（组变形已展开到子项，不单独处理）
	const gpuSet = new Set( gpuIndices );

	for ( let i = 0; i < model.morphs.length; i ++ ) {

		const morph = model.morphs[ i ];
		if ( morph.type !== MORPH.VERTEX ) continue;
		if ( gpuSet.has( i ) ) continue;

		const delta = deltasOf( i, new Set() );
		if ( ! delta ) continue;

		cpuPosition.push( { index: i, name: morph.name, delta } );

	}

	const morphTargets = gpuIndices.map( ( index ) => ( { name: model.morphs[ index ].name } ) );

	if ( morphPositions.length > 0 ) {

		geometry.morphAttributes.position = morphPositions.map( ( d ) => new Float32BufferAttribute( d, 3 ) );
		geometry.morphTargets = morphTargets;

		// 相对增量：这样 CPU 通道改过的 position 不会被绝对坐标覆盖
		geometry.morphTargetsRelative = true;

	}

	return {
		nameToIndex,
		morphTargets,
		gpuMorphIndices: gpuIndices,
		cpuMorphs: cpuPosition,
		basePositions,
		uvMorphs,
		materialMorphs,
		boneMorphs,
		groups,
		flips
	};

}

// ── 刚体 / 关节 ─────────────────────────────────────────────

function buildRigidBodies( model ) {

	const rigidBodies = new Array( model.rigidBodies.length );

	for ( let i = 0; i < model.rigidBodies.length; i ++ ) {

		const src = model.rigidBodies[ i ];

		const params = {
			boneIndex: src.boneIndex,
			groupIndex: src.groupIndex,
			groupTarget: src.groupTarget,
			shapeType: src.shapeType,
			width: src.width,
			height: src.height,
			depth: src.depth,
			position: src.position.slice( 0, 3 ),
			rotation: src.rotation.slice( 0, 3 ),
			weight: src.mass,
			positionDamping: src.positionDamping,
			rotationDamping: src.rotationDamping,
			restitution: src.restitution,
			friction: src.friction,
			type: src.type,
			name: src.name
		};

		// PMX 的刚体位置是世界坐标，MMDPhysics 要的是相对骨骼的偏移
		if ( model.format === 'pmx' && params.boneIndex !== - 1 && model.bones[ params.boneIndex ] ) {

			const bone = model.bones[ params.boneIndex ];

			params.position[ 0 ] -= bone.position[ 0 ];
			params.position[ 1 ] -= bone.position[ 1 ];
			params.position[ 2 ] -= bone.position[ 2 ];

		}

		rigidBodies[ i ] = params;

	}

	return rigidBodies;

}

function buildConstraints( model, rigidBodies ) {

	const constraints = new Array( model.constraints.length );

	for ( let i = 0; i < model.constraints.length; i ++ ) {

		const src = model.constraints[ i ];

		constraints[ i ] = {
			rigidBodyIndex1: src.rigidBodyIndex1,
			rigidBodyIndex2: src.rigidBodyIndex2,
			position: src.position.slice( 0, 3 ),
			rotation: src.rotation.slice( 0, 3 ),
			translationLimitation1: src.translationLimitation1.slice( 0, 3 ),
			translationLimitation2: src.translationLimitation2.slice( 0, 3 ),
			rotationLimitation1: src.rotationLimitation1.slice( 0, 3 ),
			rotationLimitation2: src.rotationLimitation2.slice( 0, 3 ),
			springPosition: src.springPosition.slice( 0, 3 ),
			springRotation: src.springRotation.slice( 0, 3 )
		};

		const bodyA = rigidBodies[ constraints[ i ].rigidBodyIndex1 ];
		const bodyB = rigidBodies[ constraints[ i ].rigidBodyIndex2 ];

		// MMD 里有作者把「跟随骨骼的刚体」标成物理刚体，这里按惯例纠正（与 MMDLoader 同规则）
		if ( bodyA && bodyB && bodyA.type !== 0 && bodyB.type === 2 ) {

			if ( bodyA.boneIndex !== - 1 && bodyB.boneIndex !== - 1 &&
				model.bones[ bodyB.boneIndex ] &&
				model.bones[ bodyB.boneIndex ].parentIndex === bodyA.boneIndex ) {

				bodyB.type = 1;

			}

		}

	}

	return constraints;

}
