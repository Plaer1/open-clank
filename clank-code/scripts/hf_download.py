#!/usr/bin/env python3
"""Download a Hub snapshot and print newline-delimited progress for pipelines."""
import argparse
import os
import sys

from huggingface_hub import snapshot_download
from tqdm import tqdm


class PipeProgress(tqdm):
    """Use the Hub's byte and file counters without terminal cursor controls."""

    active = True

    def display(self, msg=None, pos=None):
        if self.active and self.total:
            fraction = min(1, self.n / self.total)
            filled = int(fraction * 20)
            bar = "#" * filled + "-" * (20 - filled)
            unit = self.unit if self.unit != "it" else " files"
            print(f"FILE {self.desc} [{bar}] {fraction:.0%} {self.n}/{self.total}{unit}", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("repo_id", help="Hugging Face repository ID")
    parser.add_argument("--include", help="File pattern to include")
    parser.add_argument("--max-workers", type=int, default=os.environ.get("HF_HUB_DOWNLOAD_MAX_WORKERS", "8"))
    args = parser.parse_args()
    if args.max_workers < 1:
        parser.error("--max-workers must be positive")
    print(f"START {args.repo_id}", flush=True)
    PipeProgress.active = True
    try:
        path = snapshot_download(
            args.repo_id,
            allow_patterns=args.include,
            max_workers=args.max_workers,
            tqdm_class=PipeProgress,
        )
    except Exception as exc:
        print(f"ERROR {exc}", file=sys.stderr, flush=True)
        return 1
    finally:
        PipeProgress.active = False
    print(f"DONE {path}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
