"use client";

import { Card, SegmentedButton, useSnackbar } from "@/components/ui";
import { SEEDS } from "@/lib/m3/seeds";
import { useTheme, type ThemeMode } from "@/lib/theme/theme-provider";
import { cn } from "@/lib/utils/cn";

export function AppearanceSection() {
  const { mode, setMode, seed, setSeed, hydrated } = useTheme();
  const { show } = useSnackbar();

  return (
    <div className="space-y-4">
      <Card>
        <h2 className="type-title-medium text-on-surface">Theme</h2>
        <p className="mt-0.5 type-body-medium text-on-surface-variant">Follow your system, or pick one.</p>
        <div className="mt-3">
          <SegmentedButton
            label="Theme"
            value={hydrated ? mode : "system"}
            onChange={(value) => {
              setMode(value as ThemeMode);
              show({ message: "Theme updated" });
            }}
            options={[
              { value: "system", label: "System", icon: "brightness_auto" },
              { value: "light", label: "Light", icon: "light_mode" },
              { value: "dark", label: "Dark", icon: "dark_mode" },
            ]}
          />
        </div>
      </Card>

      <Card>
        <h2 className="type-title-medium text-on-surface">Color</h2>
        <p className="mt-0.5 type-body-medium text-on-surface-variant">
          One seed color generates every role in light and dark.
        </p>
        <div role="radiogroup" aria-label="Color" className="mt-3 flex flex-wrap gap-3">
          {SEEDS.map((option) => {
            const selected = hydrated && seed.id === option.id;
            return (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => {
                  setSeed(option.id);
                  show({ message: `${option.label} applied` });
                }}
                className={cn(
                  "flex flex-col items-center gap-1.5 rounded-xl p-1.5",
                  selected ? "bg-secondary-container" : "hover:bg-on-surface/8",
                )}
              >
                <span
                  className={cn(
                    "flex h-10 w-10 items-center justify-center rounded-full",
                    selected && "ring-2 ring-primary ring-offset-2 ring-offset-surface",
                  )}
                  style={{ backgroundColor: option.hex }}
                >
                  {selected ? <span className="material-symbols-rounded text-white" style={{ fontSize: 20 }}>check</span> : null}
                </span>
                <span className="type-label-medium text-on-surface-variant">{option.label}</span>
              </button>
            );
          })}
        </div>
      </Card>

      <Card variant="outlined">
        <h2 className="type-title-medium text-on-surface">Preview</h2>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" className="rounded-pill bg-primary px-4 py-2 type-label-large text-on-primary">
            Primary
          </button>
          <button type="button" className="rounded-pill bg-secondary-container px-4 py-2 type-label-large text-on-secondary-container">
            Selected
          </button>
          <span className="rounded-pill bg-surface-container-high px-3 py-1 type-label-medium text-on-surface-variant">
            Container
          </span>
          <span className="rounded-pill bg-success-container px-3 py-1 type-label-medium text-on-success-container">
            Success
          </span>
          <span className="rounded-pill bg-error-container px-3 py-1 type-label-medium text-on-error-container">
            Error
          </span>
        </div>
      </Card>
    </div>
  );
}
