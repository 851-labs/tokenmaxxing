import { CaretDown } from "@phosphor-icons/react/ssr";
import { cn } from "../lib/cn";
import { buttonClassName } from "./ui/button";
import { Menu } from "./ui/menu";

/**
 * One of the dashboard's filters as a dropdown: the current choice on the
 * trigger, every choice in the menu with a check on the current one.
 */
function FilterMenu<Value extends string>({
  label,
  onChange,
  options,
  value,
}: {
  /** Accessible name for the filter, e.g. "Agent". */
  label: string;
  onChange: (value: Value) => void;
  options: readonly { label: string; value: Value }[];
  value: Value;
}) {
  const selected = options.find((option) => option.value === value)?.label ?? value;

  return (
    <Menu>
      <Menu.Trigger
        aria-label={`${label}: ${selected}`}
        className={cn(buttonClassName({ size: "xs", variant: "outline" }), "h-[30px]")}
      >
        {selected}
        <CaretDown aria-hidden className="size-3.5 text-muted-foreground" />
      </Menu.Trigger>
      <Menu.Content className="max-h-(--available-height) overflow-y-auto">
        <Menu.RadioGroup onValueChange={(next: Value) => onChange(next)} value={value}>
          {options.map((option) => (
            <Menu.RadioItem key={option.value} value={option.value}>
              {option.label}
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
      </Menu.Content>
    </Menu>
  );
}

export { FilterMenu };
