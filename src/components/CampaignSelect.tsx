import { ChevronDown } from "lucide-react";
import { ALL_CAMPAIGNS, type CampaignScope } from "../hooks/useCampaignScope";
import { cn } from "../lib/format";

interface Props {
  scope: CampaignScope;
  /** Count shown beside each option; omit for names only. */
  countFor?: (campaignId: string) => number;
  className?: string;
}

/** Picks which campaign's tasks a screen shows. Renders nothing with one campaign. */
export default function CampaignSelect({ scope, countFor, className }: Props) {
  if (!scope.multi) return null;

  const label = (name: string, campaignId: string) =>
    countFor ? `${name} · ${countFor(campaignId)}` : name;

  return (
    <div className={cn("relative", className)}>
      <select
        aria-label="Filter by campaign"
        value={scope.selected}
        onChange={(event) => scope.select(event.target.value)}
        className="h-10 w-full appearance-none truncate rounded-sm border border-input bg-surface pl-3 pr-9 font-mono text-[11px] font-bold uppercase tracking-widest text-foreground transition-colors focus:outline-2 focus:outline-offset-0 focus:outline-ring"
      >
        <option value={ALL_CAMPAIGNS}>{label("All campaigns", ALL_CAMPAIGNS)}</option>
        {scope.campaigns.map((campaign) => (
          <option key={campaign.id} value={campaign.id}>
            {label(campaign.name, campaign.id)}
          </option>
        ))}
      </select>
      <ChevronDown
        className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden
      />
    </div>
  );
}
