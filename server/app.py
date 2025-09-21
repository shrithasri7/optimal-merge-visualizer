from __future__ import annotations

import heapq
from dataclasses import dataclass, asdict
from typing import List, Dict, Any, Optional, Tuple

from flask import Flask, jsonify, request, send_from_directory
from flask_cors import CORS


import os

# Configure Flask to serve the built frontend (Vite build output lives in visualizer-ui/dist)
FRONTEND_DIST = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'visualizer-ui', 'dist'))
app = Flask(__name__, static_folder=FRONTEND_DIST, static_url_path='/')
CORS(app)


@dataclass
class Node:
    id: str
    size: int
    label: str
    parentId: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def get_merge_pattern(file_sizes: List[int]) -> Tuple[List[Dict[str, Any]], int]:
    if not file_sizes:
        return [], 0

    # Each heap item is (size, unique_id)
    counter = 0
    nodes: Dict[str, Node] = {}

    # Initialize heap with leaf nodes
    heap: List[Tuple[int, str]] = []
    for sz in file_sizes:
        nid = f"n{counter}"
        counter += 1
        nodes[nid] = Node(id=nid, size=sz, label=str(sz), parentId=None)
        heap.append((sz, nid))
    heapq.heapify(heap)

    steps: List[Dict[str, Any]] = []
    total_cost = 0
    cumulative_costs: List[int] = []

    # Helper to snapshot nodes list for the frontend (stable order)
    def snapshot_nodes() -> List[Dict[str, Any]]:
        # Return nodes sorted by integer part of id to keep order stable
        return [nodes[k].to_dict() for k in sorted(nodes.keys(), key=lambda x: int(x[1:]))]

    while len(heap) > 1:
        (s1, id1) = heapq.heappop(heap)
        (s2, id2) = heapq.heappop(heap)

        merged_size = s1 + s2
        total_cost += merged_size
        cumulative_costs.append(total_cost)

        parent_id = f"n{counter}"
        counter += 1
        # Create parent node and set children parent links
        nodes[parent_id] = Node(id=parent_id, size=merged_size, label=str(merged_size), parentId=None)
        # Update children to point to parent
        # For treemap, children should reference parent; the root will have parent "" (set later when we know final root)
        if id1 in nodes:
            nodes[id1].parentId = parent_id
        if id2 in nodes:
            nodes[id2].parentId = parent_id

        # Push merged node back to heap
        heapq.heappush(heap, (merged_size, parent_id))

        # Current heap sizes for display (sorted for clarity)
        current_heap_sizes = sorted([size for size, _ in heap])

        # Snapshot nodes at this step. Determine current root (top of heap may not be root yet),
        # but for visualization we keep parent links; the actual root will be the last parent created after all merges.
        steps.append({
            "action": f"Merging {s1} and {s2}",
            "merged_size": merged_size,
            "merge": {
                "left": {"id": id1, "size": s1},
                "right": {"id": id2, "size": s2},
                "parent": {"id": parent_id, "size": merged_size},
            },
            "current_heap": current_heap_sizes,
            "nodes": snapshot_nodes(),
            "total_cost": total_cost,
            "cumulative_costs": list(cumulative_costs),
        })

    # After loop, set the final root's parentId to empty string for treemap compatibility (root has no parent)
    # The last created parent is the root if there was at least one merge. Otherwise, single element is root.
    if steps:
        root_id = steps[-1]["merge"]["parent"]["id"]
    else:
        # Single node case
        root_id = next(iter(nodes.keys()))
    for n in nodes.values():
        if n.id == root_id:
            n.parentId = ""

    # Update the nodes in the last step to ensure root parentId is ""
    if steps:
        steps[-1]["nodes"] = [nodes[k].to_dict() for k in sorted(nodes.keys(), key=lambda x: int(x[1:]))]

    return steps, total_cost


def get_merge_pattern_sequential(file_sizes: List[int]) -> Tuple[List[Dict[str, Any]], int]:
    """Non-greedy baseline: always merge the first two items in the current list, append result to end.
    This intentionally produces a higher (or equal) cost than greedy for comparison/education.
    """
    if not file_sizes:
        return [], 0

    counter = 0
    nodes: Dict[str, Node] = {}

    # Initialize leaves
    arr: List[Tuple[int, str]] = []  # (size, node_id) in current order
    for sz in file_sizes:
        nid = f"s{counter}"
        counter += 1
        nodes[nid] = Node(id=nid, size=sz, label=str(sz), parentId=None)
        arr.append((sz, nid))

    steps: List[Dict[str, Any]] = []
    total_cost = 0
    cumulative_costs: List[int] = []

    def snapshot_nodes() -> List[Dict[str, Any]]:
        return [nodes[k].to_dict() for k in sorted(nodes.keys(), key=lambda x: int(x[1:]))]

    while len(arr) > 1:
        (s1, id1) = arr.pop(0)
        (s2, id2) = arr.pop(0)
        merged_size = s1 + s2
        total_cost += merged_size
        cumulative_costs.append(total_cost)

        parent_id = f"s{counter}"
        counter += 1
        nodes[parent_id] = Node(id=parent_id, size=merged_size, label=str(merged_size), parentId=None)
        nodes[id1].parentId = parent_id
        nodes[id2].parentId = parent_id

        # Append merged at end (non-greedy)
        arr.append((merged_size, parent_id))

        current_list_sizes = [size for size, _ in arr]

        steps.append({
            "action": f"Merging {s1} and {s2}",
            "merged_size": merged_size,
            "merge": {
                "left": {"id": id1, "size": s1},
                "right": {"id": id2, "size": s2},
                "parent": {"id": parent_id, "size": merged_size},
            },
            "current_heap": current_list_sizes,  # reuse field name for UI simplicity
            "nodes": snapshot_nodes(),
            "total_cost": total_cost,
            "cumulative_costs": list(cumulative_costs),
        })

    # Determine root id
    if steps:
        root_id = steps[-1]["merge"]["parent"]["id"]
    else:
        root_id = next(iter(nodes.keys()))
    for n in nodes.values():
        if n.id == root_id:
            n.parentId = ""
    if steps:
        steps[-1]["nodes"] = [nodes[k].to_dict() for k in sorted(nodes.keys(), key=lambda x: int(x[1:]))]

    return steps, total_cost


@app.route("/visualize", methods=["POST"])
@app.route("/api/visualize", methods=["POST"])  # alias under /api for same-origin frontends
def visualize() -> Any:
    try:
        data = request.get_json(force=True)
        raw_files = data.get("files")
        if raw_files is None:
            return jsonify({"error": "Missing 'files' in request body"}), 400
        file_sizes: List[int] = [int(x) for x in raw_files]
        if any(sz < 0 for sz in file_sizes):
            return jsonify({"error": "File sizes must be non-negative integers"}), 400

        mode = str(data.get("mode", "greedy")).lower()
        compare = bool(data.get("compare", False))

        if compare:
            g_steps, g_cost = get_merge_pattern(file_sizes)
            s_steps, s_cost = get_merge_pattern_sequential(file_sizes)
            return jsonify({
                "mode": "compare",
                "greedy": {"steps": g_steps, "final_cost": g_cost},
                "sequential": {"steps": s_steps, "final_cost": s_cost},
            })

        if mode == "greedy":
            steps, total_cost = get_merge_pattern(file_sizes)
        elif mode in ("non-greedy", "sequential", "baseline"):
            steps, total_cost = get_merge_pattern_sequential(file_sizes)
            mode = "sequential"
        else:
            return jsonify({"error": f"Unknown mode '{mode}'. Use 'greedy' or 'sequential' (non-greedy)."}), 400

        return jsonify({
            "mode": mode,
            "steps": steps,
            "final_cost": total_cost,
        })
    except Exception as e:
        return jsonify({"error": str(e)}), 400


@app.route("/health", methods=["GET"])
def health() -> Any:
    return jsonify({"status": "ok"})

@app.route('/', defaults={'path': ''})
@app.route('/<path:path>')
def serve_frontend(path: str) -> Any:
    # Serve index.html for SPA routes; otherwise, serve actual file if it exists
    if os.path.exists(os.path.join(app.static_folder, path)):
        return send_from_directory(app.static_folder, path)
    index_path = os.path.join(app.static_folder, 'index.html')
    if os.path.exists(index_path):
        return send_from_directory(app.static_folder, 'index.html')
    # Fallback message if frontend is not built yet
    return jsonify({
        "message": "Frontend not built yet. Run 'npm run build' in visualizer-ui and restart.",
        "endpoints": [
            "GET /health",
            "POST /visualize or /api/visualize",
        ],
    })


if __name__ == "__main__":
    # Bind to all interfaces so others on the network can access via http://<your-ip>:5000
    app.run(host="0.0.0.0", port=5000, debug=True)
