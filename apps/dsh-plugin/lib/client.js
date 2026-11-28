/* dsh-spyhop client 半：由 apps/dsh-plugin/scripts/build.mjs 从 archmap-ui 0.2.0 的构建产物拷入（sha256 343d9fa635681a52），勿手改。 */
window.__ModuleLoader__.load({
	id: "dsh-spyhop",
	factory: (require) => {
var module = { exports: {} };
var exports = module.exports;
"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/client.ts
var client_exports = {};
__export(client_exports, {
  APP_PATH: () => APP_PATH,
  APP_TITLE: () => APP_TITLE,
  apply: () => apply,
  createAppFrame: () => createAppFrame,
  embedUrl: () => embedUrl,
  inject: () => inject,
  postTheme: () => postTheme,
  themeOf: () => themeOf
});
module.exports = __toCommonJS(client_exports);
var APP_PATH = "/dsh-spyhop/app/";
var APP_TITLE = "鲸瞰工作台";
function embedUrl(theme) {
  const q = new URLSearchParams({ embed: "1" });
  if (theme) q.set("theme", theme);
  return `${APP_PATH}?${q.toString()}`;
}
function createAppFrame(doc, theme) {
  const frame = doc.createElement("iframe");
  frame.src = embedUrl(theme);
  frame.title = APP_TITLE;
  frame.style.cssText = "border:0;width:100%;height:100%;display:block";
  return frame;
}
var inject = ["slots"];
function apply(ctx) {
  const slots = ctx.slots;
  if (!slots || typeof slots.inject !== "function" || typeof slots.register !== "function") {
    ctx.logger?.warn?.("dsh-spyhop: 宿主 slots 服务缺席——main 槽与侧栏行未注册，全页 /dsh-spyhop/app/ 仍可直接访问");
    return;
  }
  slots.inject("main", () => slots.register({ name: "main", key: "spyhop", registrant: "dsh-spyhop" }, ArchmapPanel));
  slots.inject("sidebar.panellist", () => slots.register({ name: "sidebar.panellist", id: "spyhop", order: 56, label: () => APP_TITLE }, ArchmapPanelIcon));
}
var reactCache = null;
function reactApi() {
  if (reactCache === null) {
    reactCache = require("react");
  }
  return reactCache;
}
function themeOf() {
  return getComputedStyle(document.documentElement).colorScheme === "dark" ? "dark" : "light";
}
function postTheme(frame) {
  frame?.contentWindow?.postMessage({ type: "archmap-theme", theme: themeOf() }, window.location.origin);
}
function ArchmapPanel() {
  const R = reactApi();
  const frameRef = R.useRef(null);
  const post = () => postTheme(frameRef.current);
  R.useEffect(() => {
    const ob = new MutationObserver(post);
    ob.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class"] });
    return () => ob.disconnect();
  }, []);
  return R.createElement("div", {
    style: {
      display: "flex",
      flexDirection: "column",
      width: "100%",
      height: "100%",
      minHeight: 0,
      background: "var(--dsw-alias-bg-base, #fff)",
      color: "var(--dsw-alias-label-primary, inherit)"
    }
  }, R.createElement("iframe", {
    ref: frameRef,
    src: embedUrl(themeOf()),
    title: APP_TITLE,
    onLoad: post,
    style: { flex: 1, border: 0, width: "100%", height: "100%", display: "block", background: "var(--dsw-alias-bg-base, #fff)" }
  }));
}
function ArchmapPanelIcon(props) {
  const R = reactApi();
  const size = props?.size ?? 18;
  return R.createElement(
    "svg",
    {
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.7,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": true
    },
    R.createElement("path", { d: "M3 13.2C3 9.2 6.9 6 12 6c2.1 0 4.1.6 5.6 1.7l2.9-2.2-.9 3.3c.6.9.9 1.9.9 3" }),
    R.createElement("path", { d: "M20.5 11.8c0 4.4-3.8 8-8.5 8-2.8 0-5.3-1.1-7-2.8l-1.9 1 .9-2.9" }),
    R.createElement("circle", { cx: "8.6", cy: "11.4", r: "0.6", fill: "currentColor", stroke: "none" }),
    R.createElement("path", { d: "M12.2 5.8c.2-1.2 1-2.2 2.2-2.6" })
  );
}

return module.exports;
	}
});
