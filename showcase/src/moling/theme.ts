import * as THREE from 'three';
import type { MolingTheme } from './types';

export interface MolingPalette {
  body: THREE.Color;
  bodyDeep: THREE.Color;
  tail: THREE.Color;
  eye: THREE.Color;
  dust: THREE.Color;
  dustWarm: THREE.Color;
  rim: THREE.Color;
  key: THREE.Color;
  fill: THREE.Color;
}

/** 首版只上线月夜墨石；荷塘先留参数，暂不开放入口 */
export function paletteOf(theme: MolingTheme): MolingPalette {
  if (theme === 'pond') {
    return {
      body: new THREE.Color('#7FC9A4'),
      bodyDeep: new THREE.Color('#DDF3E6'),
      tail: new THREE.Color('#8FD6B4'),
      eye: new THREE.Color('#F6E7C8'),
      dust: new THREE.Color('#F6E7C8'),
      dustWarm: new THREE.Color('#E7B7B0'),
      rim: new THREE.Color('#B7F0D8'),
      key: new THREE.Color('#FFF6E8'),
      fill: new THREE.Color('#9FE0C6')
    };
  }
  return {
    body: new THREE.Color('#0B0F14'),
    bodyDeep: new THREE.Color('#123A3A'),
    tail: new THREE.Color('#123A3A'),
    eye: new THREE.Color('#E9D8A6'),
    dust: new THREE.Color('#E9D8A6'),
    dustWarm: new THREE.Color('#FFF3D0'),
    rim: new THREE.Color('#7FA37A'),
    key: new THREE.Color('#FFE8BC'),
    fill: new THREE.Color('#6FB7B0')
  };
}
