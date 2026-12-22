"""
Transaction normalizer.
Converts raw Web3 data into clean Python dicts for our database.
"""
import re
from datetime import datetime
from decimal import Decimal
from typing import Dict, List
from loguru import logger


class TransactionNormalizer:
    """
    Converts raw Web3 transactions into our normalized format.
    """

    WEI_PER_ETH = Decimal(10 ** 18)
    WEI_PER_GWEI = Decimal(10 ** 9)

    @staticmethod
    def _to_hex_string(value) -> str:
        """Convert bytes/HexBytes/string to a single '0x...' string."""
        if value is None:
            return ""

        # HexBytes has .hex() method — returns hex without 0x
        if hasattr(value, 'hex'):
            hex_str = value.hex()
            if not hex_str.startswith('0x'):
                hex_str = '0x' + hex_str
            return hex_str

        # Already a string — ensure it starts with exactly one '0x'
        s = str(value)
        if not s.startswith('0x'):
            s = '0x' + s
        return s

    @staticmethod
    def _to_address_string(address) -> str:
        """Convert address to lowercase '0x...' string, exactly 42 chars."""
        if not address:
            return "0x0000000000000000000000000000000000000000"

        s = str(address).lower()
        if not s.startswith('0x'):
            s = '0x' + s
        if len(s) != 42 or any(ch not in '0123456789abcdef' for ch in s[2:]):
            raise ValueError(f'Invalid Ethereum address: {address!r}')
        return s

    def normalize(self, raw_tx: Dict, block: Dict) -> Dict:
        """Convert a raw Web3 transaction into our database format."""
        tx_hash = self._to_hex_string(raw_tx.get('hash'))
        sender = raw_tx.get('from')
        if sender is None or sender == '':
            raise ValueError('Transaction sender address is missing')
        from_addr = self._to_address_string(sender)

        # 'to' is None for contract creation
        to_raw = raw_tx.get('to')
        to_addr = self._to_address_string(to_raw) if to_raw else \
                  "0x0000000000000000000000000000000000000000"

        value_wei = int(raw_tx.get('value', 0) or 0)
        gas_price = int(raw_tx.get('gasPrice', 0) or 0)

        block_ts = block.get('timestamp', 0)
        timestamp = datetime.fromtimestamp(block_ts)

        return {
            'hash': tx_hash,
            'from_address': from_addr,
            'to_address': to_addr,
            'value': value_wei,
            'gas_price': gas_price,
            'gas_used': int(raw_tx.get('gas', 0) or 0),
            'block_number': int(block.get('number', 0)),
            'timestamp': timestamp,
            'status': 'confirmed',
            'risk_score': 0,
        }

    def normalize_batch(self, raw_txs: List[Dict], block: Dict) -> List[Dict]:
        """Normalize a list of transactions from the same block."""
        normalized = []
        for raw_tx in raw_txs:
            try:
                normalized.append(self.normalize(raw_tx, block))
            except Exception as e:
                logger.warning(f"Skipping malformed tx: {e}")
        return normalized


def validate_transaction_batch(raw_txs: List[Dict], normalized: List[Dict]) -> None:
    """Verify one-to-one transaction identity before the worker writes any rows."""
    seen = set()
    for position, (raw, row) in enumerate(zip(raw_txs, normalized, strict=True)):
        index = raw.get("transactionIndex")
        if index is not None and (type(index) is not int or index != position):
            raise ValueError("Transaction position differs from block order")
        value = raw.get("hash")
        if not isinstance(value, (str, bytes)):
            raise ValueError("Transaction hash missing or invalid")
        expected = TransactionNormalizer._to_hex_string(value).lower()
        if not re.fullmatch(r"0x[0-9a-f]{64}", expected):
            raise ValueError("Invalid transaction hash")
        if not isinstance(row.get("hash"), str) or row["hash"].lower() != expected:
            raise ValueError("Transaction identity changed during normalization")
        if expected in seen:
            raise ValueError("Duplicate transaction hash in block")
        seen.add(expected)
        row["hash"] = expected
