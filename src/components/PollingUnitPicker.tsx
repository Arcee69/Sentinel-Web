import { useEffect, useState } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { SelectField } from "./ui/Field";
import { STORAGE_KEYS } from "../lib/constants";
import * as service from "../services/agentService";
import type { ApiGeographicUnit, HomeUnit } from "../lib/types";

const KIND_LABEL: Record<string, string> = {
  country: "Country",
  state: "State",
  lga: "LGA",
  ward: "Ward",
  polling_unit: "Polling unit",
};

/** One chosen unit per level, from just below the start unit down. */
type PathStep = Pick<ApiGeographicUnit, "id" | "kind" | "name" | "official_code">;

const toStep = (unit: ApiGeographicUnit): PathStep => ({
  id: unit.id,
  kind: unit.kind,
  name: unit.name,
  official_code: unit.official_code,
});

const unitsKey = (geographyVersionId: string, parentId: string | null) => [
  "geography-units",
  geographyVersionId,
  parentId,
];

interface Remembered {
  geographyVersionId: string;
  rootId: string | null;
  path: PathStep[];
}

/** The last polling unit filed from, so a returning agent starts on it. */
function readRemembered(geographyVersionId: string, rootId: string | null): PathStep[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.lastPollingUnit);
    const saved = raw ? (JSON.parse(raw) as Remembered) : null;
    if (saved?.geographyVersionId === geographyVersionId && saved.rootId === rootId) {
      return Array.isArray(saved.path) ? saved.path : [];
    }
  } catch {
    /* unreadable — start fresh */
  }
  return [];
}

function remember(entry: Remembered) {
  try {
    localStorage.setItem(STORAGE_KEYS.lastPollingUnit, JSON.stringify(entry));
  } catch {
    /* storage blocked — the agent just picks again next time */
  }
}

interface Props {
  geographyVersionId: string;
  /** The agent's home unit; the picker starts below it when it's in this geography. */
  homeUnit: HomeUnit | null;
  /** Called with the chosen polling unit, or null while none is chosen. Keep it stable. */
  onChange: (unit: PathStep | null) => void;
  error?: string;
  hint?: string;
  /** Shown when the list can't load, so the agent can type the code instead. */
  onManual: () => void;
}

/**
 * Cascading State → LGA → Ward → Polling unit selects, starting from the
 * agent's home unit. A home polling unit is chosen outright; otherwise the
 * last unit filed from is restored, and any level with one option fills itself.
 */
export default function PollingUnitPicker({
  geographyVersionId,
  homeUnit,
  onChange,
  error,
  hint,
  onManual,
}: Props) {
  const home = homeUnit?.geographyVersionId === geographyVersionId ? homeUnit : null;
  const homeIsPollingUnit = home?.kind === "polling_unit";
  const rootId = home?.id ?? null;

  const queryClient = useQueryClient();

  /** What the agent picked (or what was restored); auto-filled levels are derived. */
  const [picked, setPicked] = useState<PathStep[]>(() =>
    readRemembered(geographyVersionId, rootId),
  );

  // The effective path: picked steps, plus any level that offers exactly one
  // option (the country root, a one-unit ward), which needs no tap.
  const path: PathStep[] = [];
  if (homeIsPollingUnit && home) {
    path.push({ id: home.id, kind: home.kind, name: home.name, official_code: home.code });
  } else {
    let parentId = rootId;
    for (let level = 0; ; level++) {
      const options = queryClient.getQueryData<ApiGeographicUnit[]>(
        unitsKey(geographyVersionId, parentId),
      );
      const step = picked[level] ?? (options?.length === 1 ? toStep(options[0]) : undefined);
      if (!step) break;
      path.push(step);
      if (step.kind === "polling_unit") break;
      parentId = step.id;
    }
  }

  const last = path.at(-1);
  const selected = last?.kind === "polling_unit" ? last : null;

  // Each level lists the children of the unit chosen above it.
  const parents = homeIsPollingUnit
    ? []
    : [rootId, ...path.filter((step) => step.kind !== "polling_unit").map((step) => step.id)];

  const levels = useQueries({
    queries: parents.map((parentId) => ({
      queryKey: unitsKey(geographyVersionId, parentId),
      queryFn: () => service.fetchGeographyUnits(geographyVersionId, parentId),
      // Published geography doesn't change under a campaign.
      staleTime: Infinity,
      gcTime: 24 * 60 * 60_000,
    })),
  });

  const choose = (level: number, unit: ApiGeographicUnit | undefined) => {
    const next = unit ? [...path.slice(0, level), toStep(unit)] : path.slice(0, level);
    setPicked(next);
    if (unit?.kind === "polling_unit") remember({ geographyVersionId, rootId, path: next });
  };

  // Tell the form whenever the chosen polling unit changes, including on
  // restore. Keyed on plain values: `path` is rebuilt every render.
  const selectedId = selected?.id;
  const selectedCode = selected?.official_code;
  const selectedName = selected?.name;
  useEffect(() => {
    onChange(
      selectedId && selectedCode
        ? { id: selectedId, kind: "polling_unit", official_code: selectedCode, name: selectedName ?? "" }
        : null,
    );
  }, [selectedId, selectedCode, selectedName, onChange]);

  if (homeIsPollingUnit && selected) {
    return (
      <SelectField
        label="Polling unit"
        name="unit"
        options={[{ value: selected.id, label: `${selected.official_code} · ${selected.name}` }]}
        value={selected.id}
        disabled
        hint={hint ?? "Your assigned polling unit."}
        error={error}
        required
      />
    );
  }

  const failed = levels.find((level) => level.isError);

  return (
    <div className="space-y-3">
      {levels.map((level, index) => {
        const options = level.data ?? [];
        // Skip a level that filled itself and offers no choice, like the country.
        if (options.length === 1 && options[0].kind === "country") return null;

        const parentKind = index === 0 ? home?.kind : path[index - 1]?.kind;
        const label = options[0] ? (KIND_LABEL[options[0].kind] ?? "Area") : nextLabel(parentKind);
        const isUnitLevel = options[0]?.kind === "polling_unit";

        return (
          <SelectField
            key={parents[index] ?? "root"}
            label={label}
            name={isUnitLevel ? "unit" : `level-${index}`}
            options={options.map((unit) => ({
              value: unit.id,
              label: isUnitLevel ? `${unit.official_code} · ${unit.name}` : unit.name,
            }))}
            placeholder={
              level.isPending ? "Loading…" : options.length ? `Select ${label.toLowerCase()}` : "None found"
            }
            value={path[index]?.id ?? ""}
            disabled={level.isPending || options.length === 0}
            onChange={(event) =>
              choose(index, options.find((unit) => unit.id === event.target.value))
            }
            hint={isUnitLevel ? hint : undefined}
            error={isUnitLevel || index === levels.length - 1 ? error : undefined}
            required
          />
        );
      })}

      {failed && (
        <p className="text-[11px] text-destructive">
          Couldn't load polling units.{" "}
          <button type="button" className="font-bold underline" onClick={() => void failed.refetch()}>
            Retry
          </button>{" "}
          or{" "}
          <button type="button" className="font-bold underline" onClick={onManual}>
            enter the code
          </button>
          .
        </p>
      )}
    </div>
  );
}

/** Label for a level still loading, from the kind of unit above it. */
function nextLabel(parentKind: string | undefined): string {
  const order = ["country", "state", "lga", "ward", "polling_unit"];
  const next = order[order.indexOf(parentKind ?? "") + 1];
  return (next && KIND_LABEL[next]) || "Area";
}
