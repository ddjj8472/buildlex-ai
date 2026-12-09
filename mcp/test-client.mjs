// 로컬 확인용: 번들된 MCP 서버를 띄워 도구 목록과 review_ifc·construction_plan·design_limits를 호출한다.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
const [, , url = "http://localhost:3000", ifc] = process.argv;
const t = new StdioClientTransport({ command: process.execPath, args: [new URL("./build/bundle/server/index.js", import.meta.url).pathname], env: { ...process.env, BUILDLEX_URL: url } });
const c = new Client({ name: "test", version: "1" });
await c.connect(t);
const { tools } = await c.listTools();
console.log("tools:", tools.map(x => x.name).join(", "));
const show = (r, n = 1600) => console.log((r.isError ? "ERROR " : "") + r.content.map(x => x.text).join("\n").slice(0, n), "\n---");
show(await c.callTool({ name: "server_status", arguments: {} }));
if (ifc) {
  let t0 = Date.now(); show(await c.callTool({ name: "review_ifc", arguments: { path: ifc } }), 2600); console.log("ms", Date.now() - t0);
  t0 = Date.now(); show(await c.callTool({ name: "review_ifc", arguments: { path: ifc } }), 200); console.log("cached ms", Date.now() - t0);
  show(await c.callTool({ name: "construction_plan", arguments: { path: ifc, start: "2027-03-02" } }), 700);
}
const pl = await c.listPrompts(); console.log("prompts:", pl.prompts.map(x => x.name).join(", "));
let t1 = Date.now(); show(await c.callTool({ name: "search_law", arguments: { question: "제2종일반주거지역 다세대주택 정북 일조 이격거리는?", region: "서울특별시/마포구" } }), 2500); console.log("search ms", Date.now() - t1);
show(await c.callTool({ name: "get_article", arguments: { id: "건축법시행령#86" } }), 500);
show(await c.callTool({ name: "design_limits", arguments: { zone: "제2종일반주거지역", site_area: 330, region: "서울특별시/강남구" } }), 600);
show(await c.callTool({ name: "list_regions", arguments: { query: "수원" } }), 300);
await c.close();
