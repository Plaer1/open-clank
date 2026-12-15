#!/usr/bin/env python3
"""Prepare the browser follow-up queue on a new copy of a stopped Open Clank SQLite store."""
import argparse
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from src.openclank.browser_followups import CREATE_TABLE
from src.openclank.stopped_session_copy import add_session_table


def prepare(source: Path, destination: Path):
    add_session_table(source, destination, "browser_followups", CREATE_TABLE)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path, help="new file for the prepared copy")
    args = parser.parse_args()
    prepare(args.source, args.destination)
    print("Prepared the browser follow-up queue storage on", args.destination)
