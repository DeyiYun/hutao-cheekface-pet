#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Export all layers from a PSD file into transparent PNGs under assets/layers/
and generate assets/layers.json with layer metadata (name, x, y, width, height,
zIndex, visible, opacity, groupPath, blendMode, filename).

Usage:
    python scripts/export_psd.py [path/to/file.psd] [--out assets] [--inspect-only]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from pathlib import Path
from typing import Any

from PIL import Image
from psd_tools import PSDImage
from psd_tools.api.layers import Group, Layer


def sanitize_filename(name: str, index: int, used: set[str]) -> str:
    """Create a filesystem-safe, deterministic, unique PNG filename."""
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", name).strip().strip(".")
    cleaned = re.sub(r"\s+", "_", cleaned)
    if not cleaned:
        cleaned = f"layer_{index:03d}"

    # Keep Unicode characters (e.g., Traditional Chinese layer names) if safe,
    # and guard against excessively long filenames.
    if len(cleaned) > 64:
        digest = hashlib.md5(name.encode("utf-8")).hexdigest()[:6]
        cleaned = f"{cleaned[:56]}_{digest}"

    candidate = f"{index:03d}_{cleaned}.png"
    counter = 2
    while candidate.lower() in used:
        candidate = f"{index:03d}_{cleaned}_{counter}.png"
        counter += 1
    used.add(candidate.lower())
    return candidate


def print_tree(container: Any, indent: int = 0) -> None:
    """Print PSD layer hierarchy from top to bottom (as shown in Photoshop)."""
    prefix = "  " * indent
    for layer in reversed(list(container)):
        kind = "GROUP" if layer.is_group() else layer.kind
        vis = "V" if layer.visible else "H"
        bbox = layer.bbox
        w = bbox[2] - bbox[0] if bbox else 0
        h = bbox[3] - bbox[1] if bbox else 0
        print(f"{prefix}[{vis}] ({kind}) {layer.name!r} bbox={bbox} ({w}x{h}) opacity={layer.opacity}")
        if layer.is_group():
            print_tree(layer, indent + 1)


def collect_leaf_layers(
    container: Any,
    group_path: list[str],
    parent_visible: bool,
    parent_opacity: float,
) -> list[dict[str, Any]]:
    """
    Collect leaf layers in bottom-to-top rendering order (ascending z-index).
    psd-tools iterates bottom-to-top by default.
    """
    results: list[dict[str, Any]] = []
    for layer in container:
        if layer.is_group():
            grp_visible = parent_visible and bool(layer.visible)
            grp_opacity = parent_opacity * (layer.opacity / 255.0)
            results.extend(
                collect_leaf_layers(
                    layer,
                    group_path + [layer.name],
                    grp_visible,
                    grp_opacity,
                )
            )
        else:
            results.append(
                {
                    "layer": layer,
                    "groupPath": list(group_path),
                    "effectiveVisible": parent_visible and bool(layer.visible),
                    "ownVisible": bool(layer.visible),
                    "effectiveOpacity": round(parent_opacity * (layer.opacity / 255.0), 4),
                    "ownOpacity": round(layer.opacity / 255.0, 4),
                }
            )
    return results


def export_psd(psd_path: Path, out_dir: Path, inspect_only: bool = False) -> None:
    if not psd_path.exists():
        raise FileNotFoundError(f"PSD file not found: {psd_path}")

    print(f"Loading PSD: {psd_path}")
    psd = PSDImage.open(psd_path)
    print(f"Canvas size: {psd.width} x {psd.height}, mode={psd.color_mode}, depth={psd.depth}")
    print("\n=== Layer Tree (Photoshop top-to-bottom order) ===")
    print_tree(psd)

    if inspect_only:
        return

    layers_dir = out_dir / "layers"
    layers_dir.mkdir(parents=True, exist_ok=True)

    # Clear previously exported PNGs to avoid stale files
    for old_png in layers_dir.glob("*.png"):
        old_png.unlink()

    collected = collect_leaf_layers(psd, [], True, 1.0)
    used_names: set[str] = set()
    exported_layers: list[dict[str, Any]] = []

    print(f"\n=== Exporting {len(collected)} leaf layers (bottom-to-top z-index) ===")
    z_index = 0
    for item in collected:
        layer: Layer = item["layer"]

        # Skip pure empty layers with no bounding box
        if layer.bbox is None:
            print(f"  [SKIP empty bbox] {item['groupPath']} / {layer.name!r}")
            continue

        x1, y1, x2, y2 = layer.bbox
        w, h = x2 - x1, y2 - y1
        if w <= 0 or h <= 0:
            print(f"  [SKIP zero size] {item['groupPath']} / {layer.name!r}")
            continue

        # Hidden layers return fully transparent images from composite() in some psd-tools versions.
        # Use topil() directly for hidden layers (or when composite yields empty alpha).
        pil_img: Image.Image | None = None
        if item["ownVisible"]:
            try:
                pil_img = layer.composite(force=True)
            except Exception as exc:
                print(f"  [WARN] composite() failed for {layer.name!r}: {exc}; falling back to topil()")
                pil_img = layer.topil()
        else:
            pil_img = layer.topil()

        if pil_img is None:
            print(f"  [SKIP None image] {item['groupPath']} / {layer.name!r}")
            continue

        if pil_img.mode != "RGBA":
            pil_img = pil_img.convert("RGBA")

        # Fallback: if composite returned fully transparent on a visible layer, try raw topil()
        if pil_img.getbbox() is None and item["ownVisible"]:
            raw = layer.topil()
            if raw is not None:
                raw_rgba = raw.convert("RGBA") if raw.mode != "RGBA" else raw
                if raw_rgba.getbbox() is not None:
                    pil_img = raw_rgba

        # If layer is hidden and has a mask, apply the mask to its alpha channel
        if not item["ownVisible"] and layer.has_mask() and layer.mask is not None:
            try:
                mask_img = layer.mask.topil()
                if mask_img is not None:
                    mask_l = mask_img.convert("L").resize(pil_img.size)
                    r, g, b, a = pil_img.split()
                    from PIL import ImageChops
                    a = ImageChops.multiply(a, mask_l)
                    pil_img = Image.merge("RGBA", (r, g, b, a))
            except Exception as exc:
                print(f"  [WARN] Could not apply mask to hidden layer {layer.name!r}: {exc}")

        # Align origin: topil() uses layer.bbox (x1, y1), composite may match bbox
        img_w, img_h = pil_img.size

        # Trim fully transparent padding while updating (x, y) accurately
        alpha_bbox = pil_img.getbbox()
        if alpha_bbox is None:
            print(f"  [SKIP fully transparent] {item['groupPath']} / {layer.name!r}")
            continue

        tx1, ty1, tx2, ty2 = alpha_bbox
        if (tx1, ty1, tx2, ty2) != (0, 0, img_w, img_h):
            pil_img = pil_img.crop(alpha_bbox)
            final_x = int(x1 + tx1)
            final_y = int(y1 + ty1)
            final_w = int(tx2 - tx1)
            final_h = int(ty2 - ty1)
        else:
            final_x = int(x1)
            final_y = int(y1)
            final_w = int(img_w)
            final_h = int(img_h)

        filename = sanitize_filename(layer.name, z_index, used_names)
        file_path = layers_dir / filename
        pil_img.save(file_path, format="PNG")

        blend_mode = str(getattr(layer.blend_mode, "name", layer.blend_mode))

        entry = {
            "id": f"layer_{z_index:03d}",
            "name": layer.name,
            "fullPath": "/".join(item["groupPath"] + [layer.name]),
            "groupPath": item["groupPath"],
            "file": f"assets/layers/{filename}",
            "filename": filename,
            "x": final_x,
            "y": final_y,
            "width": final_w,
            "height": final_h,
            "originalBbox": [int(x1), int(y1), int(x2), int(y2)],
            "zIndex": z_index,
            "visible": item["ownVisible"],
            "effectiveVisible": item["effectiveVisible"],
            "opacity": item["ownOpacity"],
            "effectiveOpacity": item["effectiveOpacity"],
            "blendMode": blend_mode,
        }
        exported_layers.append(entry)
        print(
            f"  [{z_index:03d}] {'V' if item['effectiveVisible'] else 'H'} "
            f"{entry['fullPath']} -> {filename} "
            f"pos=({final_x}, {final_y}) size=({final_w}x{final_h})"
        )
        z_index += 1

    # Also export a flattened composite preview for visual comparison
    preview_path = out_dir / "psd_preview.png"
    try:
        comp = psd.composite()
        if comp is not None:
            comp.save(preview_path, format="PNG")
            print(f"\nSaved composite preview: {preview_path}")
    except Exception as exc:
        print(f"\n[WARN] Could not save composite preview: {exc}")

    manifest = {
        "source": psd_path.name,
        "canvas": {
            "width": int(psd.width),
            "height": int(psd.height),
        },
        "layerCount": len(exported_layers),
        "layers": exported_layers,
    }

    manifest_path = out_dir / "layers.json"
    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(f"Saved metadata manifest: {manifest_path}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Export PSD layers to PNGs and layers.json")
    parser.add_argument("psd", nargs="?", default="hutaoPSD.psd", help="Path to PSD file")
    parser.add_argument("--out", default="assets", help="Output directory (default: assets)")
    parser.add_argument("--inspect-only", action="store_true", help="Only print layer hierarchy")
    args = parser.parse_args()

    export_psd(Path(args.psd), Path(args.out), inspect_only=args.inspect_only)


if __name__ == "__main__":
    main()
