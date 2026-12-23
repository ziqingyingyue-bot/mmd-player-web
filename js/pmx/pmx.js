/**
 * PMX 2.0 / 2.1 解析器。
 *
 * 输出纯数据对象，不做任何 three.js 相关处理：
 * 顶点（含 BDEF1/2/4、SDEF、QDEF）、面、贴图表、材质、骨骼（含 IK、付与）、
 * 变形（组 / 顶点 / 骨骼 / UV×5 / 材质 / 翻转 / 物理）、显示枠、刚体、关节。
 *
 * 参考：PMX 2.0 仕様書（PMXEditor 同梱）与 MMDFormats 的字段顺序。
 */

import { ByteReader, cstr, utf8, utf16le } from './reader.js';

/** 顶点骨骼变形类型 */
export const DEFORM = {
	BDEF1: 0,
	BDEF2: 1,
	BDEF4: 2,
	SDEF: 3,
	QDEF: 4
};

/** 变形类型 */
export const MORPH = {
	GROUP: 0,
	VERTEX: 1,
	BONE: 2,
	UV: 3,
	UV1: 4,
	UV2: 5,
	UV3: 6,
	UV4: 7,
	MATERIAL: 8,
	FLIP: 9,
	IMPULSE: 10
};

/** 材质绘制标志位 */
export const MATERIAL_FLAG = {
	BOTH_SIDES: 0x01,
	GROUND_SHADOW: 0x02,
	CAST_SHADOW: 0x04,
	RECEIVE_SHADOW: 0x08,
	DRAW_EDGE: 0x10,
	VERTEX_COLOR: 0x20,
	POINT_DRAW: 0x40,
	LINE_DRAW: 0x80
};

/** 骨骼标志位 */
export const BONE_FLAG = {
	TAIL_IS_INDEX: 0x0001,
	ROTATABLE: 0x0002,
	MOVABLE: 0x0004,
	DISPLAY: 0x0008,
	OPERABLE: 0x0010,
	IK: 0x0020,
	LOCAL_APPEND: 0x0080,
	ROTATE_APPEND: 0x0100,
	MOVE_APPEND: 0x0200,
	FIXED_AXIS: 0x0400,
	LOCAL_AXIS: 0x0800,
	AFTER_PHYSICS: 0x1000,
	EXTERNAL_PARENT: 0x2000
};

export function parsePmx( source ) {

	const r = new ByteReader( source );

	const signature = cstr( utf8, r.take( 4 ) );

	if ( signature.indexOf( 'PMX' ) !== 0 ) {

		throw new Error( '不是 PMX 文件（签名 "' + signature + '"）' );

	}

	const version = r.f32();
	const globalsCount = r.u8();
	const globals = [];

	for ( let i = 0; i < globalsCount; i ++ ) globals.push( r.u8() );

	const decoding = globals[ 0 ] === 0 ? utf16le : utf8; // 0 = UTF-16LE, 1 = UTF-8
	const extraUvCount = globals[ 1 ] || 0;
	const vertexIndexSize = globals[ 2 ];
	const textureIndexSize = globals[ 3 ];
	const materialIndexSize = globals[ 4 ];
	const boneIndexSize = globals[ 5 ];
	const morphIndexSize = globals[ 6 ];
	const rigidBodyIndexSize = globals[ 7 ];

	function text() {

		const byteLength = r.i32();
		if ( byteLength <= 0 ) return '';
		return decoding.decode( r.take( byteLength ) ).replace( /\0/g, '' );

	}

	const name = text();
	const nameEn = text();
	const comment = text();
	const commentEn = text();

	// ── 顶点 ────────────────────────────────────────────────
	const vertexCount = r.i32();
	const vertices = new Array( vertexCount );

	for ( let i = 0; i < vertexCount; i ++ ) {

		const position = r.vec3();
		const normal = r.vec3();
		const uv = r.vec2();
		const extraUvs = [];

		for ( let j = 0; j < extraUvCount; j ++ ) extraUvs.push( r.vec4() );

		const deformType = r.u8();

		const vertex = {
			index: i,
			position,
			normal,
			uv,
			extraUvs,
			deformType,
			boneIndices: [ 0, 0, 0, 0 ],
			boneWeights: [ 0, 0, 0, 0 ],
			sdef: null,
			edgeScale: 1
		};

		switch ( deformType ) {

			case DEFORM.BDEF1:

				vertex.boneIndices[ 0 ] = r.index( boneIndexSize );
				vertex.boneWeights[ 0 ] = 1;
				break;

			case DEFORM.BDEF2: {

				vertex.boneIndices[ 0 ] = r.index( boneIndexSize );
				vertex.boneIndices[ 1 ] = r.index( boneIndexSize );
				const w = r.f32();
				vertex.boneWeights[ 0 ] = w;
				vertex.boneWeights[ 1 ] = 1 - w;
				break;

			}

			case DEFORM.BDEF4:
			case DEFORM.QDEF: {

				for ( let j = 0; j < 4; j ++ ) vertex.boneIndices[ j ] = r.index( boneIndexSize );
				for ( let j = 0; j < 4; j ++ ) vertex.boneWeights[ j ] = r.f32();
				break;

			}

			case DEFORM.SDEF: {

				vertex.boneIndices[ 0 ] = r.index( boneIndexSize );
				vertex.boneIndices[ 1 ] = r.index( boneIndexSize );
				const w = r.f32();
				vertex.boneWeights[ 0 ] = w;
				vertex.boneWeights[ 1 ] = 1 - w;
				// SDEF 自带 C / R0 / R1；我们只用 C（并在构建时按权重重算，见 geometry.js）
				vertex.sdef = { c: r.vec3(), r0: r.vec3(), r1: r.vec3() };
				break;

			}

			default:
				throw new Error( '未知的顶点骨骼变形类型 ' + deformType + '（顶点 ' + i + '）' );

		}

		vertex.edgeScale = r.f32();
		vertices[ i ] = vertex;

	}

	// ── 面 ─────────────────────────────────────────────────
	const indexCount = r.i32();
	const indices = new Int32Array( indexCount );

	for ( let i = 0; i < indexCount; i ++ ) {

		indices[ i ] = r.index( vertexIndexSize, false );

	}

	// ── 贴图表 ─────────────────────────────────────────────
	const textureCount = r.i32();
	const textures = new Array( textureCount );

	for ( let i = 0; i < textureCount; i ++ ) textures[ i ] = text();

	// ── 材质 ───────────────────────────────────────────────
	const materialCount = r.i32();
	const materials = new Array( materialCount );

	for ( let i = 0; i < materialCount; i ++ ) {

		const material = {
			index: i,
			name: text(),
			nameEn: text(),
			diffuse: r.vec4(),
			specular: r.vec3(),
			specularShininess: r.f32(),
			ambient: r.vec3(),
			flag: r.u8(),
			edgeColor: r.vec4(),
			edgeSize: r.f32(),
			textureIndex: r.index( textureIndexSize ),
			environmentIndex: r.index( textureIndexSize ),
			environmentBlendMode: r.u8(),
			toonReference: 0,
			toonValue: 0,
			memo: '',
			surfaceCount: 0
		};

		// toonReference: 0 = 引用贴图表，1 = 内置 toon（0~9）
		material.toonReference = r.u8();

		if ( material.toonReference === 0 ) {

			material.toonValue = r.index( textureIndexSize );

		} else {

			material.toonValue = r.i8();

		}

		material.memo = text();
		material.surfaceCount = r.i32();

		materials[ i ] = material;

	}

	// ── 骨骼 ───────────────────────────────────────────────
	const boneCount = r.i32();
	const bones = new Array( boneCount );

	for ( let i = 0; i < boneCount; i ++ ) {

		const bone = {
			index: i,
			name: text(),
			nameEn: text(),
			position: r.vec3(),
			parentIndex: r.index( boneIndexSize ),
			layer: r.i32(),
			flag: r.u16(),
			tailIndex: - 1,
			tailOffset: null,
			grant: null,
			fixedAxis: null,
			localAxisX: null,
			localAxisZ: null,
			externalKey: null,
			ik: null
		};

		if ( bone.flag & BONE_FLAG.TAIL_IS_INDEX ) {

			bone.tailIndex = r.index( boneIndexSize );

		} else {

			bone.tailOffset = r.vec3();

		}

		if ( ( bone.flag & BONE_FLAG.ROTATE_APPEND ) || ( bone.flag & BONE_FLAG.MOVE_APPEND ) ) {

			bone.grant = {
				parentIndex: r.index( boneIndexSize ),
				ratio: r.f32(),
				isLocal: ( bone.flag & BONE_FLAG.LOCAL_APPEND ) !== 0,
				affectRotation: ( bone.flag & BONE_FLAG.ROTATE_APPEND ) !== 0,
				affectPosition: ( bone.flag & BONE_FLAG.MOVE_APPEND ) !== 0
			};

		}

		if ( bone.flag & BONE_FLAG.FIXED_AXIS ) bone.fixedAxis = r.vec3();
		if ( bone.flag & BONE_FLAG.LOCAL_AXIS ) {

			bone.localAxisX = r.vec3();
			bone.localAxisZ = r.vec3();

		}

		if ( bone.flag & BONE_FLAG.EXTERNAL_PARENT ) bone.externalKey = r.i32();

		if ( bone.flag & BONE_FLAG.IK ) {

			const target = r.index( boneIndexSize );
			const iteration = r.i32();
			const maxAngle = r.f32();
			const linkCount = r.i32();
			const links = new Array( linkCount );

			for ( let j = 0; j < linkCount; j ++ ) {

				const index = r.index( boneIndexSize );
				const angleLimitation = r.u8();
				const lower = angleLimitation === 1 ? r.vec3() : null;
				const upper = angleLimitation === 1 ? r.vec3() : null;

				links[ j ] = { index, angleLimitation, lower, upper };

			}

			bone.ik = { target, iteration, maxAngle, links };

		}

		bones[ i ] = bone;

	}

	// ── 变形 ───────────────────────────────────────────────
	const morphCount = r.i32();
	const morphs = new Array( morphCount );

	for ( let i = 0; i < morphCount; i ++ ) {

		const morph = {
			index: i,
			name: text(),
			nameEn: text(),
			panel: r.u8(),
			type: r.u8(),
			elements: []
		};

		const count = r.i32();

		for ( let j = 0; j < count; j ++ ) {

			switch ( morph.type ) {

				case MORPH.GROUP:
				case MORPH.FLIP:

					morph.elements.push( {
						index: r.index( morphIndexSize ),
						ratio: r.f32()
					} );
					break;

				case MORPH.VERTEX:

					morph.elements.push( {
						index: r.index( vertexIndexSize, false ),
						position: r.vec3()
					} );
					break;

				case MORPH.BONE:

					morph.elements.push( {
						index: r.index( boneIndexSize ),
						position: r.vec3(),
						rotation: r.vec4()
					} );
					break;

				case MORPH.UV:
				case MORPH.UV1:
				case MORPH.UV2:
				case MORPH.UV3:
				case MORPH.UV4:

					morph.elements.push( {
						index: r.index( vertexIndexSize, false ),
						uv: r.vec4()
					} );
					break;

				case MORPH.MATERIAL:

					morph.elements.push( {
						index: r.index( materialIndexSize ),
						operation: r.u8(),
						diffuse: r.vec4(),
						specular: r.vec3(),
						specularShininess: r.f32(),
						ambient: r.vec3(),
						edgeColor: r.vec4(),
						edgeSize: r.f32(),
						textureCoefficient: r.vec4(),
						sphereCoefficient: r.vec4(),
						toonCoefficient: r.vec4()
					} );
					break;

				case MORPH.IMPULSE:

					morph.elements.push( {
						index: r.index( rigidBodyIndexSize ),
						local: r.u8() === 1,
						velocity: r.vec3(),
						torque: r.vec3()
					} );
					break;

				default:
					throw new Error( '未知的变形类型 ' + morph.type + '（' + morph.name + '）' );

			}

		}

		morphs[ i ] = morph;

	}

	// ── 显示枠 ─────────────────────────────────────────────
	const frameCount = r.i32();
	const displayFrames = new Array( frameCount );

	for ( let i = 0; i < frameCount; i ++ ) {

		const frame = {
			name: text(),
			nameEn: text(),
			special: r.u8() === 1,
			items: []
		};

		const count = r.i32();

		for ( let j = 0; j < count; j ++ ) {

			const type = r.u8(); // 0 = 骨骼, 1 = 变形
			const index = r.index( type === 0 ? boneIndexSize : morphIndexSize );
			frame.items.push( { type, index } );

		}

		displayFrames[ i ] = frame;

	}

	// ── 刚体 ───────────────────────────────────────────────
	const rigidBodyCount = r.i32();
	const rigidBodies = new Array( rigidBodyCount );

	for ( let i = 0; i < rigidBodyCount; i ++ ) {

		const rb = {
			index: i,
			name: text(),
			nameEn: text(),
			boneIndex: r.index( boneIndexSize ),
			groupIndex: r.u8(),
			groupTarget: r.u16(),
			shapeType: r.u8(),
			width: r.f32(),
			height: r.f32(),
			depth: r.f32(),
			position: r.vec3(),
			rotation: r.vec3(),
			mass: r.f32(),
			positionDamping: r.f32(),
			rotationDamping: r.f32(),
			restitution: r.f32(),
			friction: r.f32(),
			type: r.u8()
		};

		rigidBodies[ i ] = rb;

	}

	// ── 关节 ───────────────────────────────────────────────
	const constraintCount = r.i32();
	const constraints = new Array( constraintCount );

	for ( let i = 0; i < constraintCount; i ++ ) {

		constraints[ i ] = {
			index: i,
			name: text(),
			nameEn: text(),
			rigidBodyIndex1: r.index( rigidBodyIndexSize ),
			rigidBodyIndex2: r.index( rigidBodyIndexSize ),
			position: r.vec3(),
			rotation: r.vec3(),
			translationLimitation1: r.vec3(),
			translationLimitation2: r.vec3(),
			rotationLimitation1: r.vec3(),
			rotationLimitation2: r.vec3(),
			springPosition: r.vec3(),
			springRotation: r.vec3()
		};

	}

	// ── 软体（2.1）─────────────────────────────────────────
	let softBodyCount = 0;
	if ( version > 2.05 && r.remaining >= 4 ) softBodyCount = r.i32();

	const model = {
		format: 'pmx',
		version,
		metadata: {
			globals: { extraUvCount, vertexIndexSize, textureIndexSize, materialIndexSize, boneIndexSize, morphIndexSize, rigidBodyIndexSize },
			vertexCount,
			indexCount,
			materialCount,
			boneCount,
			morphCount,
			rigidBodyCount,
			constraintCount,
			softBodyCount,
			skinDeformTypes: countDeformTypes( vertices )
		},
		name,
		nameEn,
		comment,
		commentEn,
		vertices,
		indices,
		textures,
		materials,
		bones,
		morphs,
		displayFrames,
		rigidBodies,
		constraints,
		softBodiesSkipped: softBodyCount
	};

	toRightHand( model );

	return model;

}

/**
 * MMD 用左手系（Z 朝屏幕里），three 用右手系。
 * 镜像 z 之后：位置取反 z、四元数取反 x/y、欧拉取反 x/y、三角形绕序 0<->2 互换。
 * 顺序与官方 mmdparser 的 leftToRight* 一致，这样下游（physics / IK / 动画）不用再关心。
 */
export function toRightHand( model ) {

	const z = ( v ) => {

		if ( v && v.length === 4 ) v[ 2 ] = - v[ 2 ];
		else if ( v && v.length === 3 ) v[ 2 ] = - v[ 2 ];

	};

	const quat = ( q ) => {

		if ( ! q ) return;
		q[ 0 ] = - q[ 0 ];
		q[ 1 ] = - q[ 1 ];

	};

	const euler = ( e ) => {

		if ( ! e ) return;
		e[ 0 ] = - e[ 0 ];
		e[ 1 ] = - e[ 1 ];

	};

	const range = ( a, b ) => {

		const tmp = - b[ 2 ];
		b[ 2 ] = - a[ 2 ];
		a[ 2 ] = tmp;

	};

	const eulerRange = ( a, b ) => {

		const t0 = - b[ 0 ];
		const t1 = - b[ 1 ];
		b[ 0 ] = - a[ 0 ];
		b[ 1 ] = - a[ 1 ];
		a[ 0 ] = t0;
		a[ 1 ] = t1;

	};

	// 顶点
	for ( let i = 0; i < model.vertices.length; i ++ ) {

		const v = model.vertices[ i ];
		z( v.position );
		z( v.normal );

		if ( v.sdef ) {

			z( v.sdef.c );
			z( v.sdef.r0 );
			z( v.sdef.r1 );

		}

	}

	// 三角形绕序
	const indices = model.indices;
	for ( let i = 0; i + 2 < indices.length; i += 3 ) {

		const tmp = indices[ i ];
		indices[ i ] = indices[ i + 2 ];
		indices[ i + 2 ] = tmp;

	}

	// 骨骼
	for ( let i = 0; i < model.bones.length; i ++ ) {

		const bone = model.bones[ i ];
		z( bone.position );
		z( bone.tailOffset );
		z( bone.fixedAxis );
		z( bone.localAxisX );
		z( bone.localAxisZ );

	}

	// 骨骼变形
	for ( let i = 0; i < model.morphs.length; i ++ ) {

		const morph = model.morphs[ i ];
		if ( morph.type !== MORPH.BONE ) continue;

		for ( let j = 0; j < morph.elements.length; j ++ ) {

			z( morph.elements[ j ].position );
			quat( morph.elements[ j ].rotation );

		}

	}

	// 刚体
	for ( let i = 0; i < model.rigidBodies.length; i ++ ) {

		const body = model.rigidBodies[ i ];
		z( body.position );
		euler( body.rotation );

	}

	// 关节
	for ( let i = 0; i < model.constraints.length; i ++ ) {

		const c = model.constraints[ i ];
		z( c.position );
		euler( c.rotation );
		range( c.translationLimitation1, c.translationLimitation2 );
		eulerRange( c.rotationLimitation1, c.rotationLimitation2 );
		z( c.springPosition );

	}

	return model;

}

function countDeformTypes( vertices ) {

	const table = { BDEF1: 0, BDEF2: 0, BDEF4: 0, SDEF: 0, QDEF: 0 };

	for ( let i = 0; i < vertices.length; i ++ ) {

		switch ( vertices[ i ].deformType ) {

			case DEFORM.BDEF1: table.BDEF1 ++; break;
			case DEFORM.BDEF2: table.BDEF2 ++; break;
			case DEFORM.BDEF4: table.BDEF4 ++; break;
			case DEFORM.SDEF: table.SDEF ++; break;
			case DEFORM.QDEF: table.QDEF ++; break;

		}

	}

	return table;

}
