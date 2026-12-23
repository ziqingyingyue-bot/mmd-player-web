/**
 * SDEF 蒙皮注入。
 *
 * PMX 的 SDEF（球面变形）并不是 BDEF 那种「线性混合」：
 * 顶点被视为绕两根骨骼连线的一个球面上的点，
 * 球心 C 随两骨加权移动、半径向量 R 随两骨加权旋转。
 *
 *   C' = w0 * M0 * C + w1 * M1 * C
 *   R' = w0 * rot(M0) * R + w1 * rot(M1) * R
 *   pos' = C' + R'
 *
 * 绑定姿势下 M0 = M1 = I，于是 pos' = C + R = 原顶点，与 BDEF 一致。
 * three 的 skinning_vertex 只会做线性混合，所以这里整段替换掉。
 */

import { addShaderHook } from './material.js';

const SDEF_VERTEX_CODE = /* glsl */`
#ifdef USE_SKINNING
	vec4 skinVertex = bindMatrix * vec4( transformed, 1.0 );
	vec4 skinned = vec4( 0.0 );
	if ( aSdefW > 0.5 ) {
		vec4 cBind = bindMatrix * vec4( aSdefC, 1.0 );
		vec3 rBind = ( bindMatrix * vec4( transformed - aSdefC, 0.0 ) ).xyz;
		vec4 cOut = boneMatX * cBind * skinWeight.x + boneMatY * cBind * skinWeight.y;
		vec3 rOut = mat3( boneMatX ) * rBind * skinWeight.x + mat3( boneMatY ) * rBind * skinWeight.y;
		skinned = vec4( cOut.xyz + rOut, 1.0 );
		skinned += boneMatZ * skinVertex * skinWeight.z;
		skinned += boneMatW * skinVertex * skinWeight.w;
	} else {
		skinned += boneMatX * skinVertex * skinWeight.x;
		skinned += boneMatY * skinVertex * skinWeight.y;
		skinned += boneMatZ * skinVertex * skinWeight.z;
		skinned += boneMatW * skinVertex * skinWeight.w;
	}
	transformed = ( bindMatrixInverse * skinned ).xyz;
#endif
`;

const SDEF_PARS = /* glsl */`
attribute vec3 aSdefC;
attribute vec3 aSdefR;
attribute float aSdefW;
`;

/** 给一个材质装上 SDEF 蒙皮（同一几何体的所有材质都要装） */
export function attachSdef( material ) {

	addShaderHook( material, ( shader ) => {

		shader.vertexShader = shader.vertexShader
			.replace( '#include <common>', '#include <common>\n' + SDEF_PARS )
			.replace( '#include <skinning_vertex>', SDEF_VERTEX_CODE );

	} );

	return material;

}

export { SDEF_VERTEX_CODE };
