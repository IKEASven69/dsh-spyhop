//! 内置 demo 图（`/api/graph?project=demo`）：演示与接线用的固定数据，形状与真实图一致，
//! 不读写任何磁盘项目。

use serde_json::{json, Value};

pub const DEMO_PROJECT: &str = "demo";

pub fn demo_graph(layers: &[String], detail: &[String]) -> Value {
    json!({
        "project": DEMO_PROJECT,
        "layers": layers,
        "detail": detail,
        "features": [
            { "id": "F1", "name": "演示·采集", "note": "fixture 数据", "files": ["lib/state.mjs", "lib/sources.mjs"] },
            { "id": "F2", "name": "演示·渲染", "note": "fixture 数据", "files": ["ui/render.js"] }
        ],
        "flowEdges": [
            { "id": "e1", "from": "F1", "to": "F2", "label": "采集完进入渲染", "source": "manual" }
        ],
        "nodes": [
            { "key": "feature:F1", "kind": "feature", "label": "演示·采集" },
            { "key": "feature:F2", "kind": "feature", "label": "演示·渲染" },
            { "key": "dir:lib", "kind": "dir", "label": "lib" },
            { "key": "dir:ui", "kind": "dir", "label": "ui" },
            { "key": "file:index.js", "kind": "file", "label": "index.js" },
            { "key": "file:lib/state.mjs", "kind": "file", "label": "state.mjs" },
            { "key": "file:lib/sources.mjs", "kind": "file", "label": "sources.mjs" },
            { "key": "file:ui/render.js", "kind": "file", "label": "render.js" }
        ],
        "edges": [
            { "from": "file:index.js", "to": "file:ui/render.js", "kind": "import" },
            { "from": "file:ui/render.js", "to": "file:lib/state.mjs", "kind": "import" },
            { "from": "file:lib/state.mjs", "to": "file:lib/sources.mjs", "kind": "import" },
            { "from": "feature:F1", "to": "file:lib/state.mjs", "kind": "mount" },
            { "from": "feature:F1", "to": "file:lib/sources.mjs", "kind": "mount" },
            { "from": "feature:F2", "to": "file:ui/render.js", "kind": "mount" }
        ],
        "mounts": { "F1": 2, "F2": 1 },
        "head": null,
        "dirty": false,
        "uncommitted": null,
        "reanchor": false,
        "reanchor_ratio": 0.0,
        "reanchor_mappings": [],
        "timings": { "scan_ms": 0, "parse_ms": 0, "graph_ms": 0, "total_ms": 0 }
    })
}
