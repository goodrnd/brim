---
name: stamp-image
description: Put images, logos or text on a 3D model as a two-colour inlay, an engraving or a raised emboss, and inspect or write Bambu Studio 3MF projects from code. Use when asked to add a picture, logo, icon, text or label to a part, to swap the logo on a model, or to list what is inside a 3MF.
---

# Stamp images and text on a model

`packages/core/scripts/stamp.ts` does the whole job. Run it from the repo root.

## Steps

1. List the objects in the 3MF and pick one that has a single body and a flat face, such as a "no logo" variant:

   ```sh
   node packages/core/scripts/stamp.ts models/x2toolbox_v2.3mf
   ```

   Each line under an object is one body with its filament slot and size. An object that already has a logo shows it as a second body; its size and filament are the values to copy.

2. Stamp the image and write a preview:

   ```sh
   node packages/core/scripts/stamp.ts models/x2toolbox_v2.3mf --object 11 \
     --image logo.png --width 70 --out out.3mf --preview out.png
   ```

   To stamp several things at once, repeat `--image`, `--width` and `--at` together, once per item and in the same order. `--image text:X2D` stamps text. This puts a logo in the middle and a label in the top right corner:

   ```sh
   node packages/core/scripts/stamp.ts models/x2toolbox_v2.3mf --object 11 \
     --image logo.png --width 70 --at 0,0 \
     --image text:X2D --width 24 --at 62,38 \
     --out out.3mf --preview out.png
   ```

3. Read the preview image. It shows the stamped face from outside the part, so the image must read the right way round and sit where it was asked. Fix with `--at`, `--width` or `--face` and run again.

4. When Bambu Studio is installed, slice the result to prove it prints, and for an inlay check that two filaments are used:

   ```sh
   /Applications/BambuStudio.app/Contents/MacOS/BambuStudio --slice 0 --outputdir <dir> --export-3mf sliced.3mf out.3mf
   ```

   `<dir>/result.json` has `return_code` 0 on success, and `Metadata/slice_info.config` inside `sliced.3mf` lists the grams per filament. Run it from an empty directory: it writes `result.json` there too.

## Options

| Option       | Default  | Meaning                                                                                                                                                                                 |
| ------------ | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--mode`     | `inlay`  | `inlay` cuts the image in and fills it with a second body in another filament. `engrave` only cuts. `emboss` raises it.                                                                 |
| `--face`     | `bottom` | The side of the object as it lies on the plate. Lids are usually printed outer face down, so `bottom` is the visible face and gets the textured plate finish.                           |
| `--width`    | `60`     | Width of the inked area in mm. Height follows the image or text.                                                                                                                        |
| `--depth`    | `0.6`    | How deep the inlay or engraving goes, or how high the emboss stands, in mm. 0.6 is three 0.2 mm layers, which hides the body colour under an inlay.                                     |
| `--at`       | `0,0`    | Offset of the item's centre from the face's centre in mm, as you look at the face: x to the right, y up. For a corner, take half the face size minus half the item size minus a margin. |
| `--extruder` | `2`      | Filament slot of the inlay.                                                                                                                                                             |
| `--invert`   | off      | Stamp the light areas instead of the dark ones.                                                                                                                                         |

Ink is whatever is dark once the image lies on white, so black on transparent and black on white both work. A photo or a multi-colour logo needs reducing to one colour first. Text is set in the system's bold sans font.

## Limits

- The face is the flat top or bottom of the object's bounding box. Curved, tilted or recessed faces are not handled.
- Items must not overlap each other.
- The object must be one closed solid. Stamp a blank variant, not one that already has a logo.
- The output is one object on one plate. It keeps the source project's printer, filaments and print settings, so open it in Bambu Studio to change the printer.
- Lines thinner than about 0.5 mm at the chosen width will not print with a 0.4 mm nozzle.

## Code

For anything the script does not cover, use the functions it is built from, all in `@brim/core` and usable in the browser:

- `packages/core/src/threemf.ts`: `read3mf` returns each object's bodies with name, filament and triangles. `write3mf` writes bodies as one multi-filament Bambu Studio object.
- `packages/core/src/stamp.ts`: `inkSolid` turns a one-channel bitmap into a solid. `stamp` places one or more of them on a face and returns the new body, plus the inlay body for `inlay`.
- `packages/core/src/csg.ts`: `boolean(a, b, 'add' | 'subtract' | 'intersect')` on triangle soups.

A body here is one solid of an object, which Bambu Studio calls a part. A Brim Part is the whole object (see `docs/domain.md`).
