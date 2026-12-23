#!/usr/bin/env python3
"""Prepare channel intake, delivery and context storage on a settled SQLite copy."""
import argparse
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src.openclank.channels.journal import SCHEMA
from src.openclank.stopped_session_copy import add_session_tables


def prepare(source: Path, destination: Path):
    tables = ("channel_receipts", "channel_reply_parts", "channel_context_subscriptions")
    add_session_tables(source, destination, tables, SCHEMA)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    prepare(args.source, args.destination)
    print("Prepared channel receipts on", args.destination)
