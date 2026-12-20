from src.api.graph_routes import _directed_paths, _motifs


def edge(source, target, block, value="10"):
    return {
        "source": source, "target": target, "block_number": block,
        "tx_hash": f"tx{block}", "value_wei": value,
    }


def test_paths_require_positive_value_and_increasing_blocks():
    edges = [
        edge("A", "B", 105),
        edge("B", "C", 100),
        edge("B", "D", 105),
        edge("B", "E", 106, "0"),
        edge("B", "F", 107),
    ]
    paths = _directed_paths("A", edges, 3)
    assert [path["addresses"] for path in paths] == [["A", "B"], ["A", "B", "F"]]


def test_repeated_payments_are_not_fan_out():
    motifs = _motifs([edge("A", "B", block) for block in range(3)])
    assert motifs["fan_out"] == []
    assert motifs["fan_in"] == []
