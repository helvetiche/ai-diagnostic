import { CaretDownIcon } from "@phosphor-icons/react";

import { DEVICE_CATEGORIES } from "@/lib/deviceCatalog";
import { cn } from "@/lib/utils";
import type { DeviceCategory } from "@/types/device";

export function DeviceCategorySelect({
  id,
  value,
  onChange,
  className,
}: {
  id: string;
  value: DeviceCategory;
  onChange: (category: DeviceCategory) => void;
  className?: string;
}) {
  return (
    <div className={cn("relative inline-flex items-center", className)}>
      <select
        id={id}
        aria-label="Device category"
        value={value}
        onChange={(event) => onChange(event.target.value as DeviceCategory)}
        className="h-8 w-full appearance-none bg-surface-muted pr-7 pl-2.5 text-[11px] text-foreground focus:ring-2 focus:ring-ring focus:outline-none"
      >
        {DEVICE_CATEGORIES.map((category) => (
          <option key={category.id} value={category.id}>
            {category.label}
          </option>
        ))}
      </select>
      <CaretDownIcon
        size={10}
        className="pointer-events-none absolute right-2 text-muted-foreground"
        aria-hidden="true"
      />
    </div>
  );
}
