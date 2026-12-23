import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { OutlineEffect } from 'three/addons/effects/OutlineEffect.js';

import { downloadDataURL } from './utils.js';

/**
 * 舞台：渲染器 / 场景 / 灯 / 地面 / 轨道相机 / 描边
 * 只负责“画”，不认识 MMD。
 */
export class Viewer {

	constructor( host ) {

		this.host = host;

		this.options = {
			outline: true,
			shadow: true,
			grid: true,
			light: 0.95,
			bg: 0x1a1d24,
			cameraAnim: true
		};

		this.fps = 0;
		this._fpsAcc = 0;
		this._fpsFrames = 0;

		this.renderer = new THREE.WebGLRenderer( {
			antialias: true,
			preserveDrawingBuffer: true,   // 截图用
			powerPreference: 'high-performance'
		} );
		this.renderer.setPixelRatio( Math.min( window.devicePixelRatio, 2 ) );
		this.renderer.shadowMap.enabled = true;
		this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
		host.appendChild( this.renderer.domElement );

		// MMD 专用描边：读取 material.userData.outlineParameters
		this.effect = new OutlineEffect( this.renderer, {
			defaultThickness: 0.0035,
			defaultColor: [ 0, 0, 0 ],
			defaultAlpha: 0.85,
			defaultKeepAlive: true
		} );

		this.scene = new THREE.Scene();
		this.scene.background = new THREE.Color( this.options.bg );

		this.camera = new THREE.PerspectiveCamera( 45, 1, 0.1, 6000 );
		this.camera.position.set( 0, 13, 34 );

		this.controls = new OrbitControls( this.camera, this.renderer.domElement );
		this.controls.target.set( 0, 10, 0 );
		this.controls.enableDamping = true;
		this.controls.dampingFactor = 0.08;
		this.controls.minDistance = 1.5;
		this.controls.maxDistance = 500;
		this.controls.maxPolarAngle = Math.PI * 0.495;
		this.controls.update();

		this._buildLights();
		this._buildGround();
		this._observe();

	}

	_buildLights() {

		this.ambient = new THREE.AmbientLight( 0x666666, 1 );
		this.scene.add( this.ambient );

		this.mainLight = new THREE.DirectionalLight( 0xffffff, this.options.light );
		this.mainLight.position.set( - 18, 34, 24 );
		this.mainLight.castShadow = true;

		const s = 32;
		const cam = this.mainLight.shadow.camera;
		cam.left = - s; cam.right = s; cam.top = s; cam.bottom = - s;
		cam.near = 1; cam.far = 160;
		cam.updateProjectionMatrix();

		this.mainLight.shadow.mapSize.set( 2048, 2048 );
		this.mainLight.shadow.bias = - 0.0008;
		this.mainLight.shadow.normalBias = 0.02;
		this.scene.add( this.mainLight );

		this.rimLight = new THREE.DirectionalLight( 0x8aa0ff, 0.28 );
		this.rimLight.position.set( 16, 12, - 22 );
		this.scene.add( this.rimLight );

	}

	_buildGround() {

		this.ground = new THREE.Group();

		// 只接收阴影的透明地面
		this.shadowPlane = new THREE.Mesh(
			new THREE.PlaneGeometry( 400, 400 ),
			new THREE.ShadowMaterial( { color: 0x000000, opacity: 0.34 } )
		);
		this.shadowPlane.rotation.x = - Math.PI / 2;
		this.shadowPlane.receiveShadow = true;
		this.ground.add( this.shadowPlane );

		this.grid = new THREE.GridHelper( 60, 30, 0x39415a, 0x252b3a );
		this.grid.position.y = 0.002;
		this.grid.material.transparent = true;
		this.grid.material.opacity = 0.7;
		this.ground.add( this.grid );

		this.scene.add( this.ground );

	}

	_observe() {

		this._ro = new ResizeObserver( () => this.resize() );
		this._ro.observe( this.host );
		this.resize();

	}

	resize() {

		const w = this.host.clientWidth || 1;
		const h = this.host.clientHeight || 1;

		this.camera.aspect = w / h;
		this.camera.updateProjectionMatrix();

		this.renderer.setSize( w, h, false );
		this.effect.setSize( w, h );

	}

	/** 让相机框住一个 Box3 */
	frameBox( box ) {

		if ( ! box || box.isEmpty() ) return;

		const size = new THREE.Vector3();
		const center = new THREE.Vector3();
		box.getSize( size );
		box.getCenter( center );

		const radius = Math.max( size.x, size.y, size.z ) * 0.5 || 10;
		const fov = THREE.MathUtils.degToRad( this.camera.fov );
		const dist = radius / Math.sin( fov * 0.5 ) * 1.45;

		this.controls.target.copy( center );
		this.controls.target.y = center.y;

		const dir = new THREE.Vector3( 0, 0.22, 1 ).normalize();
		this.camera.position.copy( center ).addScaledVector( dir, dist );
		this.camera.near = Math.max( 0.1, dist / 400 );
		this.camera.far = dist * 40;
		this.camera.updateProjectionMatrix();

		this.controls.update();

	}

	setOutline( on ) {

		this.options.outline = !! on;

	}

	setShadow( on ) {

		this.options.shadow = !! on;
		this.mainLight.castShadow = !! on;
		this.shadowPlane.visible = !! on;
		if ( this.options.grid ) this.grid.visible = true;

	}

	setGrid( on ) {

		this.options.grid = !! on;
		this.grid.visible = !! on;

	}

	setLight( v ) {

		this.options.light = v;
		this.mainLight.intensity = v;

	}

	setBackground( hex ) {

		this.options.bg = hex;
		this.scene.background.setHex( hex );

	}

	/** 相机被 VMD 驱动时，把手动操作停掉 */
	setControlsEnabled( on ) {

		this.controls.enabled = !! on;

	}

	screenshot( name ) {

		// 先干净地渲染一帧（描边也要在里面），再取像素
		if ( this.options.outline ) this.effect.render( this.scene, this.camera );
		else this.renderer.render( this.scene, this.camera );

		downloadDataURL( name || ( 'mmd_' + Date.now() + '.png' ), this.renderer.domElement.toDataURL( 'image/png' ) );

	}

	render( dt ) {

		// 相机被 VMD 接管时不要动轨道控制器，否则每帧都会把相机拽回去
		if ( this.controls.enabled ) this.controls.update();

		if ( this.options.outline ) {

			this.effect.render( this.scene, this.camera );

		} else {

			this.renderer.render( this.scene, this.camera );

		}

		this._fpsAcc += dt;
		this._fpsFrames ++;

		if ( this._fpsAcc >= 0.5 ) {

			this.fps = Math.round( this._fpsFrames / this._fpsAcc );
			this._fpsAcc = 0;
			this._fpsFrames = 0;

		}

	}

}
