"use client";
// 자동설계 대안의 3D 매스 뷰어: 용도·세대 타입·층별 색, 세대 타입 라벨, 법규 가능 볼륨(정북 사선 + 대지 안의 공지),
// 서울 기준 태양 위치로 그림자(동지·춘추분·하지, 시각), 캡처·glTF·OBJ 내보내기.
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { OBJExporter } from "three/addons/exporters/OBJExporter.js";
import { CSS2DObject, CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js";
import { addLights, buildMass, type ColorMode, sunVector } from "@/lib/design/mass3d";
import type { DesignLimits, DesignSite, DesignVariant } from "@/lib/design/types";

export type MassViewerApi = { capture: () => string; gltf: () => Promise<Blob>; obj: () => Blob; reset: () => void };
export type Sun = { month: number; day: number; hour: number } | null;

type Props = { site: DesignSite; v: DesignVariant; limits: DesignLimits | null; mode: ColorMode; envelope: boolean; sun: Sun; labels: boolean; dark?: boolean };

const MassViewer = forwardRef<MassViewerApi, Props>(function MassViewer({ site, v, limits, mode, envelope, sun, labels, dark }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const st = useRef<{ renderer: THREE.WebGLRenderer; label: CSS2DRenderer; scene: THREE.Scene; cam: THREE.PerspectiveCamera; controls: OrbitControls; mass?: THREE.Group; light?: THREE.DirectionalLight; radius: number; center: THREE.Vector3; frame: number; home?: () => void } | null>(null);

  // Renderer, camera, controls — once.
  useEffect(() => {
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    el.appendChild(renderer.domElement);
    const label = new CSS2DRenderer();
    label.domElement.className = "mv-labels";
    el.appendChild(label.domElement);
    const scene = new THREE.Scene();
    const cam = new THREE.PerspectiveCamera(32, 1, 0.3, 5000);
    const controls = new OrbitControls(cam, renderer.domElement);
    controls.enableDamping = true;
    controls.maxPolarAngle = Math.PI / 2 - 0.02;
    const s = { renderer, label, scene, cam, controls, radius: 30, center: new THREE.Vector3(), frame: 0 } as NonNullable<typeof st.current>;
    st.current = s;
    const size = () => {
      const w = el.clientWidth || 600, h = el.clientHeight || 420;
      renderer.setSize(w, h, false);
      renderer.domElement.style.width = "100%"; renderer.domElement.style.height = "100%";
      label.setSize(w, h);
      cam.aspect = w / h; cam.updateProjectionMatrix();
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(el);
    const loop = () => { s.frame = requestAnimationFrame(loop); controls.update(); renderer.render(scene, cam); label.render(scene, cam); };
    loop();
    return () => { cancelAnimationFrame(s.frame); ro.disconnect(); controls.dispose(); renderer.dispose(); el.innerHTML = ""; st.current = null; };
  }, []);

  // Scene contents.
  useEffect(() => {
    const s = st.current;
    if (!s) return;
    const old = s.scene.children.slice();
    for (const o of old) { s.scene.remove(o); o.traverse(x => { const m = x as THREE.Mesh; m.geometry?.dispose?.(); if (x instanceof CSS2DObject) x.element.remove(); }); }
    const { group, labels: anchors, radius, center } = buildMass(site, v, mode, { limits, envelope, dark });
    s.scene.add(group);
    s.mass = group;
    s.light = addLights(s.scene, radius, center);
    if (labels) for (const a of anchors) {
      const d = document.createElement("span");
      d.className = "mv-tag";
      d.textContent = a.text;
      d.style.setProperty("--tag", a.color);
      const o = new CSS2DObject(d);
      o.position.copy(a.at);
      s.scene.add(o);
    }
    const first = s.radius === 30 && s.center.lengthSq() === 0;
    s.radius = radius; s.center = center;
    s.home = () => {
      s.cam.position.copy(center).add(new THREE.Vector3(0.85, 0.8, 1.1).normalize().multiplyScalar(radius * 2.75));
      s.controls.target.copy(center);
      s.cam.near = 0.3; s.cam.far = radius * 40; s.cam.updateProjectionMatrix();
    };
    if (first) s.home();
  }, [site, v, mode, envelope, labels, limits, dark]);

  // Sun.
  useEffect(() => {
    const s = st.current;
    if (!s?.light) return;
    const dir = sun ? sunVector(sun.month, sun.day, sun.hour) : new THREE.Vector3(0.45, 0.8, 0.5).normalize();
    s.light.intensity = dir ? (sun ? 2.2 : 1.6) : 0.05;
    s.light.castShadow = !!dir;
    if (dir) s.light.position.copy(s.center).add(dir.clone().multiplyScalar(s.radius * 3));
  }, [sun, site, v, mode, envelope, labels, limits, dark]);

  useImperativeHandle(ref, () => ({
    capture: () => { const s = st.current!; s.renderer.render(s.scene, s.cam); return s.renderer.domElement.toDataURL("image/png"); },
    gltf: () => new Promise<Blob>((resolve, reject) => {
      const s = st.current!;
      new GLTFExporter().parse(s.mass!, r => resolve(new Blob([r as ArrayBuffer], { type: "model/gltf-binary" })), e => reject(e), { binary: true });
    }),
    obj: () => new Blob([new OBJExporter().parse(st.current!.mass!)], { type: "text/plain" }),
    reset: () => st.current?.home?.(),
  }), []);

  return <div ref={host} className="mv" />;
});

export default MassViewer;
