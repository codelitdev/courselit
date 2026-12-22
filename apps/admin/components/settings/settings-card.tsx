import type { ReactNode } from "react";
import { CourseLitLoading } from "@/components/loading";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

/**
 * The card every settings tab puts its content in: an icon and title, a short
 * description and an optional action on the right, as on the Team tab.
 */
export function SettingsCard({
  icon,
  title,
  description,
  action,
  children,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-4">
        <div>
          <CardTitle className="flex items-center gap-2">
            {icon}
            {title}
          </CardTitle>
          {description ? (
            <CardDescription>{description}</CardDescription>
          ) : null}
        </div>
        {action}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

/**
 * The loading state of a settings section: centred in the body of the
 * section's card, so every section loads in the same place. Draw the card's
 * header straight away and put this in its body; while even the header is
 * unknown, use `SettingsSectionLoading` instead.
 */
export function SettingsCardLoading({ label = "Loading" }: { label?: string }) {
  return <CourseLitLoading label={label} className="py-10" />;
}

/** A card with only the loading state in it, for a section that can't draw its header yet. */
export function SettingsSectionLoading({ label = "Loading" }: { label?: string }) {
  return (
    <Card>
      <CardContent className="pt-6">
        <SettingsCardLoading label={label} />
      </CardContent>
    </Card>
  );
}
