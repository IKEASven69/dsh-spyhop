//! 布局覆盖层合并（K7，PLAN §6 / D6）：layout.json 已存坐标 × 当前图的确定性合并视图。
//!
//! 纯函数、零 IO——`archmapd` 的 `GET /api/layout?merge=1` 是它的 HTTP 面；
//! K8 的重锚跟随（改名后坐标迁移）也复用这里。语义三条：
//! - 存活节点保坐标：图里还在、layout.json 里有坐标的节点原样保留；
//! - 新节点挂邻居：图里新出现（无已存坐标）的节点挂到「连接最多的已定位存活邻居」右侧一列；
//! - 孤儿只报告不删除：layout.json 里有、图里没有的 key 是孤儿（feature/delete 等写操作留下），
//!   合并视图不包含它们，但 layout.json 从不因读取而被改动。
//!
//! 版式常量与前端布局（`ui/src/canvas/layout.ts`）一致：功能主行 x = 40 + i·256。
//! 内核只给确定性建议坐标，不做防重叠下推——那是前端版式的职责（契约 layout 节）。

use std::collections::{BTreeMap, BTreeSet};

use crate::protocol::layout::Pos;

/// 自动版式起点（与 `ui/src/canvas/layout.ts` 的 LEFT/MAIN_Y/COL_W 对齐）。
pub const LEFT: f64 = 40.0;
/// 相邻两列的列宽（挂邻居 = 邻居右侧一列）。
pub const COL_W: f64 = 256.0;
/// 功能主行 y。
pub const MAIN_Y: f64 = 40.0;

/// 当前图的存活节点与边。边归一为无向端点对（连接数不分方向）并累计条数——
/// 同一对节点间的多条边（如 mount + import）都算连接；端点不在 `nodes` 里的边
/// （被引用节点缺失，如 flows/edges 引用了已删节点）直接忽略。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LiveGraph {
    pub nodes: BTreeSet<String>,
    /// 归一无向端点对 → 边条数。
    pub edges: BTreeMap<(String, String), usize>,
}

impl LiveGraph {
    pub fn new() -> Self {
        Self::default()
    }

    /// 加一条边（任意方向传入都归一为字典序端点对；自环丢弃）。
    pub fn add_edge(&mut self, a: &str, b: &str) {
        if a == b {
            return;
        }
        let key = if a < b { (a.into(), b.into()) } else { (b.into(), a.into()) };
        *self.edges.entry(key).or_insert(0) += 1;
    }

    /// 邻接表：`key → 各存活邻居的连接边数`（缺失端点的边不计，行为在此明确）。
    fn adjacency(&self, key: &str) -> BTreeMap<&str, usize> {
        let mut deg = BTreeMap::new();
        for ((a, b), n) in &self.edges {
            if !self.nodes.contains(a) || !self.nodes.contains(b) {
                continue; // 被引用节点缺失：忽略该边
            }
            let other = if a == key { b.as_str() } else if b == key { a.as_str() } else { continue };
            *deg.entry(other).or_insert(0usize) += n;
        }
        deg
    }
}

/// 合并结果：`positions` 只含存活节点；`placed` 是本次新摆的 key（处理序 = 字典序）；`orphans` 是孤儿 key（字典序）。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct MergedLayout {
    pub positions: BTreeMap<String, Pos>,
    pub placed: Vec<String>,
    pub orphans: Vec<String>,
}

/// 合并布局覆盖层。确定性：新节点按 key 字典序处理；邻居平手取字典序小者。
pub fn merge_overlay(saved: &BTreeMap<String, Pos>, live: &LiveGraph) -> MergedLayout {
    let mut out = MergedLayout::default();
    // ① 存活节点保坐标；saved 里有、图里没有的进孤儿报告（layout.json 不动）。
    for (key, pos) in saved {
        if live.nodes.contains(key) {
            out.positions.insert(key.clone(), *pos);
        } else {
            out.orphans.push(key.clone());
        }
    }
    // ② 新节点挂到连接最多的已定位存活邻居右侧一列；无已定位邻居走自动版式起点。
    // 同一邻居被第 k 个新节点挂载 → 再右移 k 列，避免全部叠在同一点。
    let mut hangs: BTreeMap<String, usize> = BTreeMap::new();
    let mut grid = 0usize;
    let fresh: Vec<&String> = live.nodes.iter().filter(|k| !saved.contains_key(*k)).collect();
    for key in fresh {
        // 候选邻居：相连且已定位（有已存坐标或本轮已摆）。BTreeMap 按字典序遍历，
        // 严格大于才换人 → 连接数平手时字典序小者胜出。
        let mut best: Option<(&str, usize, &Pos)> = None;
        for (other, deg) in live.adjacency(key) {
            let Some(pos) = out.positions.get(other) else { continue };
            match best {
                Some((_, bd, _)) if bd >= deg => {}
                _ => best = Some((other, deg, pos)),
            }
        }
        let pos = match best {
            Some((other, _, p)) => {
                let k = hangs.entry(other.to_string()).or_insert(0usize);
                let x = p.x + COL_W * (*k as f64 + 1.0);
                *k += 1;
                Pos { x, y: p.y }
            }
            None => {
                let p = Pos { x: LEFT + COL_W * grid as f64, y: MAIN_Y };
                grid += 1;
                p
            }
        };
        out.positions.insert(key.clone(), pos);
        out.placed.push(key.clone());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pos(x: f64, y: f64) -> Pos {
        Pos { x, y }
    }

    fn keys(set: &[&str]) -> BTreeSet<String> {
        set.iter().map(|s| s.to_string()).collect()
    }

    fn saved(pairs: &[(&str, f64, f64)]) -> BTreeMap<String, Pos> {
        pairs.iter().map(|(k, x, y)| (k.to_string(), pos(*x, *y))).collect()
    }

    #[test]
    fn live_nodes_keep_saved_positions_verbatim() {
        let s = saved(&[("feature:F1", 296.0, 170.0), ("file:lib/a.mjs", -12.5, 300.25)]);
        let mut live = LiveGraph { nodes: keys(&["feature:F1", "file:lib/a.mjs"]), ..Default::default() };
        live.add_edge("feature:F1", "file:lib/a.mjs");
        let m = merge_overlay(&s, &live);
        assert_eq!(m.positions["feature:F1"], pos(296.0, 170.0));
        assert_eq!(m.positions["file:lib/a.mjs"], pos(-12.5, 300.25));
        assert!(m.placed.is_empty() && m.orphans.is_empty());
    }

    #[test]
    fn orphans_are_reported_not_dropped_silently() {
        let s = saved(&[("feature:F1", 10.0, 20.0), ("feature:GONE", 1.0, 2.0), ("file:lib/gone.mjs", 3.0, 4.0)]);
        let live = LiveGraph { nodes: keys(&["feature:F1"]), ..Default::default() };
        let m = merge_overlay(&s, &live);
        assert_eq!(m.orphans, vec!["feature:GONE".to_string(), "file:lib/gone.mjs".to_string()]);
        assert_eq!(m.positions.len(), 1);
    }

    #[test]
    fn new_node_hangs_beside_most_connected_located_neighbor() {
        // b 与 F1 之间 2 条边（同对多边都计入连接数）、与 a 之间 1 条 → 连接最多的 F1 胜。
        let s = saved(&[("feature:F1", 100.0, 80.0), ("file:lib/a.mjs", 500.0, 90.0)]);
        let mut live = LiveGraph { nodes: keys(&["feature:F1", "file:lib/a.mjs", "file:lib/b.mjs"]), ..Default::default() };
        live.add_edge("file:lib/a.mjs", "file:lib/b.mjs");
        live.add_edge("feature:F1", "file:lib/b.mjs");
        live.add_edge("file:lib/b.mjs", "feature:F1"); // 反向传入归一到同一对 → F1 计 2
        let m = merge_overlay(&s, &live);
        assert_eq!(m.placed, vec!["file:lib/b.mjs".to_string()]);
        assert_eq!(m.positions["file:lib/b.mjs"], pos(100.0 + COL_W, 80.0));
    }

    #[test]
    fn tie_breaks_by_lexicographically_smaller_neighbor() {
        let s = saved(&[("file:a.mjs", 0.0, 0.0), ("file:c.mjs", 900.0, 0.0)]);
        let mut live = LiveGraph {
            nodes: keys(&["file:a.mjs", "file:c.mjs", "file:n.mjs"]),
            ..Default::default()
        };
        live.add_edge("file:a.mjs", "file:n.mjs");
        live.add_edge("file:c.mjs", "file:n.mjs"); // 两边各 1 条 → 平手
        let m = merge_overlay(&s, &live);
        assert_eq!(m.positions["file:n.mjs"], pos(COL_W, 0.0), "平手取字典序小的 file:a.mjs");
    }

    #[test]
    fn edges_to_missing_nodes_are_ignored() {
        // 边引用了图里不存在的节点（被引用节点缺失）：忽略，不 panic、不把它当邻居。
        let s = saved(&[("file:lib/a.mjs", 40.0, 40.0)]);
        let mut live = LiveGraph { nodes: keys(&["file:lib/a.mjs", "file:lib/new.mjs"]), ..Default::default() };
        live.add_edge("file:lib/new.mjs", "file:lib/deleted.mjs");
        live.add_edge("file:lib/new.mjs", "file:lib/a.mjs");
        let m = merge_overlay(&s, &live);
        assert_eq!(m.positions["file:lib/new.mjs"], pos(40.0 + COL_W, 40.0));
    }

    #[test]
    fn no_located_neighbor_falls_back_to_grid_origin() {
        let live = LiveGraph { nodes: keys(&["dir:lib", "dir:web"]), ..Default::default() };
        let m = merge_overlay(&BTreeMap::new(), &live);
        assert_eq!(m.positions["dir:lib"], pos(LEFT, MAIN_Y));
        assert_eq!(m.positions["dir:web"], pos(LEFT + COL_W, MAIN_Y));
        assert_eq!(m.placed, vec!["dir:lib".to_string(), "dir:web".to_string()]);
    }

    #[test]
    fn multiple_new_nodes_on_same_neighbor_shift_right_per_hang() {
        let s = saved(&[("feature:F1", 100.0, 60.0)]);
        let mut live = LiveGraph {
            nodes: keys(&["feature:F1", "file:x.mjs", "file:y.mjs", "file:z.mjs"]),
            ..Default::default()
        };
        for n in ["file:x.mjs", "file:y.mjs", "file:z.mjs"] {
            live.add_edge("feature:F1", n);
        }
        let m = merge_overlay(&s, &live);
        assert_eq!(m.positions["file:x.mjs"], pos(100.0 + COL_W, 60.0));
        assert_eq!(m.positions["file:y.mjs"], pos(100.0 + 2.0 * COL_W, 60.0));
        assert_eq!(m.positions["file:z.mjs"], pos(100.0 + 3.0 * COL_W, 60.0));
    }

    #[test]
    fn newly_placed_node_can_anchor_later_ones() {
        // b 挂 a 旁后也已定位，c 与 b 相连且无其它已定位邻居 → 挂 b 旁（链式）。
        let s = saved(&[("file:lib/a.mjs", 0.0, 10.0)]);
        let mut live = LiveGraph {
            nodes: keys(&["file:lib/a.mjs", "file:lib/b.mjs", "file:lib/c.mjs"]),
            ..Default::default()
        };
        live.add_edge("file:lib/a.mjs", "file:lib/b.mjs");
        live.add_edge("file:lib/b.mjs", "file:lib/c.mjs");
        let m = merge_overlay(&s, &live);
        let b = m.positions["file:lib/b.mjs"];
        let c = m.positions["file:lib/c.mjs"];
        assert_eq!(b, pos(COL_W, 10.0));
        assert_eq!(c, pos(b.x + COL_W, 10.0));
    }

    #[test]
    fn empty_inputs_are_inert() {
        let m = merge_overlay(&BTreeMap::new(), &LiveGraph::new());
        assert_eq!(m, MergedLayout::default());
        // 全孤儿：图空、saved 非空。
        let s = saved(&[("feature:F9", 1.0, 1.0)]);
        let m = merge_overlay(&s, &LiveGraph::new());
        assert!(m.positions.is_empty() && m.placed.is_empty());
        assert_eq!(m.orphans, vec!["feature:F9".to_string()]);
    }
}
