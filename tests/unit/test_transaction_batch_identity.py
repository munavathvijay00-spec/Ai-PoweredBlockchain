import pytest
from hexbytes import HexBytes

from src.blockchain.normalizer import TransactionNormalizer, validate_transaction_batch


A = "0x" + "ab" * 32
B = "0x" + "cd" * 32


def test_normalized_batch_preserves_order_and_canonicalizes_hashes():
    raw = [{"hash": HexBytes(A), "transactionIndex": 0},
           {"hash": B[2:].upper(), "transactionIndex": 1}]
    for tx in raw:
        tx["from"] = "0x" + "11" * 20
    rows = TransactionNormalizer().normalize_batch(raw, {"number": 7, "timestamp": 100})
    validate_transaction_batch(raw, rows)
    assert [row["hash"] for row in rows] == [A, B]
    validate_transaction_batch([], [])


def test_duplicate_hash_across_formats():
    raw = [{"hash": HexBytes(A)}, {"hash": A[2:].upper()}]
    with pytest.raises(ValueError, match="Duplicate"):
        validate_transaction_batch(raw, [{"hash": A}, {"hash": A}])


@pytest.mark.parametrize("value", [None, "", "0x01", "0x" + "g" * 64, bytes(33)])
def test_invalid_transaction_hash(value):
    with pytest.raises(ValueError, match="hash"):
        validate_transaction_batch([{"hash": value}], [{"hash": A}])


def test_normalization_must_preserve_identity():
    with pytest.raises(ValueError, match="identity"):
        validate_transaction_batch([{"hash": A}], [{"hash": B}])


def test_wrong_transaction_index():
    with pytest.raises(ValueError, match="position"):
        validate_transaction_batch([{"hash": A, "transactionIndex": 1}], [{"hash": A}])
