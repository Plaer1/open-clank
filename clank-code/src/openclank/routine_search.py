"""Classify the existing bounded search tools. Files still enforces authority."""
import os


def search_review_category(tool: str, args: dict, *, workspace: str = "") -> str:
    from src.permission_mode import sensitive_file_path

    if not isinstance(args, dict) or not workspace or not os.path.isabs(workspace):
        return "file_sensitive"
    try:
        if tool == "grep":
            if (args.get("include_hidden") or
                    str(args.get("mode") or "literal").lower() not in ("literal", "fixed")):
                return "file_sensitive"
            pattern = args.get("file_glob") or args.get("glob") or args.get("include") or ""
            if sensitive_file_path(pattern.replace("\\", "/")):
                return "file_sensitive"
            paths = [args.get("path", "")]
        elif tool == "search_code":
            from src.openclank.code_query import validate_query
            query = validate_query(args)
            if "raw" in query["channels"] and not query.get("read"):
                return "file_sensitive"
            paths = [(query.get("read") or {}).get("rel_path", "")]
            for stage in [query, *query.get("stages", [])]:
                filters = stage.get("filter", {})
                paths.extend(filters[key] for key in ("rel_path", "path_prefix") if key in filters)
        else:
            return "file_sensitive"
        root = os.path.realpath(workspace)
        for path in paths:
            value = os.path.expanduser(path.strip())
            target = os.path.realpath(os.path.join(workspace, value))
            if (os.path.commonpath((root, target)) != root or sensitive_file_path(target)
                    or sensitive_file_path(value.replace("\\", "/"))):
                return "file_sensitive"
    except (AttributeError, OSError, TypeError, ValueError):
        return "file_sensitive"
    return "file_read"
