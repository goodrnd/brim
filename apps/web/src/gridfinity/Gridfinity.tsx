import {Button, Grid, Heading, IconButton, SegmentedControl, Stack, Text} from '@earendil-works/elanor-react';
import {useEffect, useState} from 'react';
import {clampGridfinity, describeGridfinity, PITCH, UNIT, type Gridfinity} from '@brim/core/gridfinity.ts';
import {fits, size} from '@brim/core/model.ts';
import type {Printer} from '@brim/core/slicer.ts';
import {AddIcon, RemoveIcon} from '../ui/icons.ts';
import {hasServerStorage} from '../lib/store.ts';
import type {Entry} from '../lib/library.ts';
import {SimpleViewer} from '../parts/SimpleViewer.tsx';

type Field = 'width' | 'depth' | 'height' | 'compartments';
// Baseplates use only the first two.
const fields: Array<{field: Field; label: string; mm?: number}> = [
  {field: 'width', label: 'Width', mm: PITCH},
  {field: 'depth', label: 'Depth', mm: PITCH},
  {field: 'height', label: 'Height', mm: UNIT},
  {field: 'compartments', label: 'Compartments'},
];

/** Gridfinity bins and baseplates by the unit: pick a size, see it, make it a Part. */
export function GridfinityPage(props: {printer: Printer; theme: string; onCreate: (e: Entry) => void}) {
  const {printer, theme, onCreate} = props;
  const [spec, setSpec] = useState<Gridfinity>({kind: 'bin', width: 2, depth: 1, height: 3, compartments: 1});
  const [built, setBuilt] = useState<{spec: Gridfinity; positions: Float32Array} | {spec: Gridfinity; error: string}>();
  useEffect(() => {
    const worker = new Worker(new URL('./gridfinity.worker.ts', import.meta.url), {type: 'module'});
    worker.onmessage = ({data}: MessageEvent<Float32Array | string>) =>
      setBuilt(typeof data === 'string' ? {spec, error: data} : {spec, positions: data});
    worker.onerror = (event) => setBuilt({spec, error: event.message});
    worker.postMessage(spec);
    return () => worker.terminate();
  }, [spec]);
  // The last good mesh stays on screen while the next one builds.
  const positions = built && 'positions' in built ? built.positions : undefined;
  const mm = positions
    ? size(positions)
        .map((v) => Math.round(v * 10) / 10)
        .join(' × ')
    : '';

  return (
    <Stack gap="xLarge" align="stretch">
      <Stack gap="small">
        <Heading level={1} variant="marketing" size={2}>
          Gridfinity
        </Heading>
        <Text className="muted">Bins and baseplates on the 42 mm grid.</Text>
      </Stack>
      <Grid.Root>
        <Grid.Item span={{base: 'full', small: 4}}>
          <div className="prompt-hero">
            <SegmentedControl.Root
              aria-label="Kind"
              value={[spec.kind]}
              onValueChange={(v) => v[0] && setSpec((s) => ({...s, kind: v[0] as Gridfinity['kind']}))}
            >
              <SegmentedControl.Item value="bin">Bin</SegmentedControl.Item>
              <SegmentedControl.Item value="baseplate">Baseplate</SegmentedControl.Item>
            </SegmentedControl.Root>
            {(spec.kind === 'bin' ? fields : fields.slice(0, 2)).map(({field, label, mm: unit}) => {
              const step = (d: number) => clampGridfinity({...spec, [field]: spec[field] + d});
              return (
                <Stack key={field} direction="row" gap="auto" align="center">
                  <Text>
                    {label}
                    {unit && <span className="muted"> {spec[field] * unit} mm</span>}
                  </Text>
                  <Stack direction="row" gap="xSmall" align="center">
                    <IconButton
                      aria-label={`Less ${label.toLowerCase()}`}
                      disabled={step(-1)[field] === spec[field]}
                      onClick={() => setSpec(step(-1))}
                    >
                      <RemoveIcon />
                    </IconButton>
                    <output aria-label={label} className="count">
                      {spec[field]}
                    </output>
                    <IconButton
                      aria-label={`More ${label.toLowerCase()}`}
                      disabled={step(1)[field] === spec[field]}
                      onClick={() => setSpec(step(1))}
                    >
                      <AddIcon />
                    </IconButton>
                  </Stack>
                </Stack>
              );
            })}
            {!hasServerStorage() && (
              <Text>This part is only kept in this tab. Export it as an STL before closing or reloading the tab.</Text>
            )}
            <Button
              iconStart={<AddIcon />}
              disabled={built?.spec !== spec || !positions}
              onClick={() =>
                positions &&
                onCreate({
                  prompt: describeGridfinity(spec),
                  changes: [`${mm} mm`],
                  model: {type: 'mesh', name: describeGridfinity(spec), positions},
                })
              }
            >
              Create part
            </Button>
          </div>
        </Grid.Item>
        <Grid.Item span={{base: 'full', small: 8}}>
          <Stack gap="xSmall" align="stretch">
            {positions && <SimpleViewer positions={positions} bed={[printer.bed[0], printer.bed[1]]} theme={theme} />}
            {built && 'error' in built ? (
              <Text className="negative">Could not build it: {built.error}</Text>
            ) : (
              positions && (
                <Text className={fits(positions, printer.bed) ? 'muted' : 'negative'}>
                  {mm} mm · {fits(positions, printer.bed) ? 'Fits' : 'Too big for'} the {printer.name} bed
                </Text>
              )
            )}
          </Stack>
        </Grid.Item>
      </Grid.Root>
    </Stack>
  );
}
