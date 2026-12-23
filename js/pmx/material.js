/**
 * PMX 材质构建。
 *
 * three 官方的 MMDToonMaterial 没有单独导出（写在 MMDLoader.js 里），所以这里自己拼：
 *   - 底色 / 透明度 / 环境色 → MeshToonMaterial(color, opacity, emissive)
 *   - 卡通渐变 → gradientMap（把 toon 贴图采样成 4 像素的 DataTexture）
 *   - 球面贴图（.sph / .spa）→ onBeforeCompile 里加一段「视空间法线取 UV」的采样
 *   - 描边 → userData.outlineParameters（给 OutlineEffect 用）
 *
 * SDEF 蒙皮的着色器改写也在这一层挂上去（见 sdef.js）。
 */

import {
	AddOperation,
	Color,
	CustomBlending,
	DataTexture,
	DoubleSide,
	FrontSide,
	LinearFilter,
	MeshToonMaterial,
	MultiplyOperation,
	NearestFilter,
	OneMinusSrcAlphaFactor,
	RepeatWrapping,
	RGBAFormat,
	SrcAlphaFactor,
	DstAlphaFactor,
	UnsignedByteType
} from 'three';

const GRADIENT_STEPS = 4;

// MMD 内置 toon01..toon10 的近似色阶（找不到自带贴图时兜底）
const DEFAULT_RAMPS = [
	[ 0.35, 0.62, 0.82, 1.0 ],
	[ 0.42, 0.66, 0.85, 1.0 ],
	[ 0.30, 0.58, 0.80, 1.0 ],
	[ 0.48, 0.70, 0.88, 1.0 ],
	[ 0.38, 0.64, 0.86, 1.0 ],
	[ 0.25, 0.50, 0.75, 1.0 ],
	[ 0.55, 0.75, 0.90, 1.0 ],
	[ 0.20, 0.45, 0.72, 1.0 ],
	[ 0.45, 0.68, 0.86, 1.0 ],
	[ 0.32, 0.60, 0.84, 1.0 ]
];

function makeGradientTexture( ramp ) {

	const data = new Uint8Array( GRADIENT_STEPS * 4 );

	for ( let i = 0; i < GRADIENT_STEPS; i ++ ) {

		const v = Math.round( Math.min( 1, Math.max( 0, ramp[ i ] ) ) * 255 );

		data[ i * 4 + 0 ] = v;
		data[ i * 4 + 1 ] = v;
		data[ i * 4 + 2 ] = v;
		data[ i * 4 + 3 ] = 255;

	}

	const texture = new DataTexture( data, GRADIENT_STEPS, 1, RGBAFormat, UnsignedByteType );
	texture.minFilter = LinearFilter;
	texture.magFilter = LinearFilter;
	texture.generateMipmaps = false;
	texture.needsUpdate = true;

	return texture;

}

/** 从 toon 贴图的图片里采出 4 个色阶 */
export function gradientFromImage( image ) {

	try {

		const canvas = document.createElement( 'canvas' );
		canvas.width = GRADIENT_STEPS;
		canvas.height = 1;

		const ctx = canvas.getContext( '2d', { willReadFrequently: true } );
		ctx.drawImage( image, 0, 0, GRADIENT_STEPS, 1, 0, 0, GRADIENT_STEPS, 1 );

		const pixels = ctx.getImageData( 0, 0, GRADIENT_STEPS, 1 ).data;

		if ( pixels.length !== GRADIENT_STEPS * 4 ) return null;

		const candidate = new DataTexture( new Uint8Array( pixels ), GRADIENT_STEPS, 1, RGBAFormat, UnsignedByteType );
		candidate.minFilter = LinearFilter;
		candidate.magFilter = LinearFilter;
		candidate.generateMipmaps = false;
		candidate.needsUpdate = true;

		return candidate;

	} catch ( e ) {

		return null;

	}

}

export function defaultGradient( toonIndex ) {

	const index = Math.abs( toonIndex ) % DEFAULT_RAMPS.length;
	return makeGradientTexture( DEFAULT_RAMPS[ index ] );

}

/**
 * 着色器改写统一入口：同一材质可能既要挂球面贴图，又要替换蒙皮代码（SDEF），
 * 只能有一个 onBeforeCompile，所以这里排队。
 */
export function addShaderHook( material, hook ) {

	if ( ! material.userData.MMD ) material.userData.MMD = {};
	if ( ! material.userData.MMD.shaderHooks ) material.userData.MMD.shaderHooks = [];

	const hooks = material.userData.MMD.shaderHooks;
	hooks.push( hook );

	if ( material.userData.MMD.shaderHooked ) return;

	material.userData.MMD.shaderHooked = true;

	material.onBeforeCompile = function ( shader, renderer ) {

		for ( let i = 0; i < hooks.length; i ++ ) hooks[ i ]( shader, renderer, material );

		material.userData.MMD.shader = shader;

	};

	material.needsUpdate = true;

}

/**
 * 给材质挂上球面贴图（视空间法线 → UV）。
 * MMD 的 sph 用乘算、spa 用加算。
 */
function attachSphereMap( material, texture, combine ) {

	material.userData.MMD = material.userData.MMD || {};
	material.userData.MMD.sphereMap = texture;
	material.userData.MMD.sphereCombine = combine;

	addShaderHook( material, ( shader ) => {

		shader.uniforms.sphereMap = { value: texture };
		shader.uniforms.sphereStrength = { value: 1.0 };
		shader.uniforms.sphereAdd = { value: combine === AddOperation ? 1 : 0 };

		shader.fragmentShader = shader.fragmentShader
			.replace(
				'#include <common>',
				[
					'#include <common>',
					'uniform sampler2D sphereMap;',
					'uniform float sphereStrength;',
					'uniform float sphereAdd;'
				].join( '\n' )
			)
			.replace(
				'vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;',
				[
					'vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;',
					'vec2 sphereUv = normalize( vNormal ).xy * 0.5 + 0.5;',
					'vec4 sphereSample = texture2D( sphereMap, sphereUv );',
					'if ( sphereAdd > 0.5 ) {',
					'  outgoingLight += sphereSample.rgb * sphereSample.a * sphereStrength;',
					'} else {',
					'  outgoingLight *= mix( vec3( 1.0 ), sphereSample.rgb * 2.0, sphereSample.a * sphereStrength );',
					'}'
				].join( '\n' )
			);

	} );

}

/**
 * 构建材质数组。
 *
 * @param {Object} model 解析结果
 * @param {Object} ctx
 *   - textureLoader: THREE.TextureLoader（负责 URL 解析与缓存）
 *   - resolveTexture(index) -> { url, name } | null
 *   - resolveToon(material) -> { url, name, isDefault } | null
 *   - onReady?: (materials) => void
 * @returns {Array} 材质数组（贴图异步就位）
 */
export function buildMaterials( model, ctx ) {

	const materials = [];

	for ( let i = 0; i < model.materials.length; i ++ ) {

		const src = model.materials[ i ];

		const diffuse = new Color().fromArray( src.diffuse );
		const opacity = src.diffuse[ 3 ];

		const material = new MeshToonMaterial( {
			name: src.name || ( 'material_' + i ),
			color: diffuse,
			opacity,
			transparent: opacity !== 1.0,
			emissive: new Color().fromArray( src.ambient ),
			vertexColors: false,
			side: ( src.flag & 0x01 ) === 1 ? DoubleSide : ( opacity === 1.0 ? FrontSide : DoubleSide )
		} );

		material.depthWrite = opacity === 1.0;
		material.blending = CustomBlending;
		material.blendSrc = SrcAlphaFactor;
		material.blendDst = OneMinusSrcAlphaFactor;
		material.blendSrcAlpha = SrcAlphaFactor;
		material.blendDstAlpha = DstAlphaFactor;

		material.userData.MMD = {
			materialIndex: i,
			flag: src.flag,
			diffuse: src.diffuse.slice(),
			ambient: src.ambient.slice(),
			specular: src.specular.slice(),
			shininess: src.specularShininess,
			sphereMode: src.environmentBlendMode,
			toonMode: src.toonReference
		};

		// 描边
		material.userData.outlineParameters = {
			thickness: src.edgeSize / 300,
			color: src.edgeColor.slice( 0, 3 ),
			alpha: src.edgeColor[ 3 ],
			visible: ( src.flag & 0x10 ) !== 0 && src.edgeSize > 0.0
		};

		// 底色贴图
		const mapInfo = src.textureIndex >= 0 && ctx.resolveTexture ? ctx.resolveTexture( src.textureIndex ) : null;

		if ( mapInfo ) {

			const texture = ctx.textureLoader.load( mapInfo.url, ( tex ) => {

				tex.wrapS = RepeatWrapping;
				tex.wrapT = RepeatWrapping;
				if ( ctx.anisotropy ) tex.anisotropy = ctx.anisotropy;
				tex.flipY = true;
				tex.needsUpdate = true;

				if ( ctx.detectTransparency && tex.image ) {

					const transparent = ctx.detectTransparency( tex.image );
					if ( transparent ) {

						material.transparent = true;
						material.depthWrite = false;

					}

				}

			} );

			texture.wrapS = RepeatWrapping;
			texture.wrapT = RepeatWrapping;
			material.map = texture;
			material.userData.MMD.mapFileName = mapInfo.name;
			material.emissive.multiplyScalar( 0.2 );

		}

		// 球面贴图（0 关闭 / 1 乘算 / 2 加算 / 3 附带 uv 的乘算）
		const sphereMode = src.environmentBlendMode;
		const sphereInfo = src.environmentIndex >= 0 && ( sphereMode === 1 || sphereMode === 2 ) && ctx.resolveTexture
			? ctx.resolveTexture( src.environmentIndex )
			: null;

		if ( sphereInfo ) {

			const sphereTexture = ctx.textureLoader.load( sphereInfo.url );
			sphereTexture.wrapS = sphereTexture.wrapT = RepeatWrapping;
			attachSphereMap( material, sphereTexture, sphereMode === 1 ? MultiplyOperation : AddOperation );

		}

		// 卡通色阶：toonReference 1 = 共用 toon00..toon10，0 = 走贴图表
		material.gradientMap = defaultGradient( src.toonReference === 1 ? src.toonValue : 0 );

		const toonInfo = ctx.resolveToon ? ctx.resolveToon( src ) : null;

		if ( toonInfo && toonInfo.url ) {

			const toonTexture = ctx.textureLoader.load( toonInfo.url, ( tex ) => {

				const gradient = gradientFromImage( tex.image );
				if ( gradient ) {

					material.gradientMap.dispose();
					material.gradientMap = gradient;
					material.needsUpdate = true;

				}

			} );

			toonTexture.minFilter = NearestFilter;
			toonTexture.magFilter = NearestFilter;

		}

		materials.push( material );

	}

	return materials;

}
