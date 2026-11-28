/**
 * Domain model for SMHP Sentinel Connect (agent PWA).
 *
 * Two layers live here. The `Api*` shapes are what the Sentinel API returns,
 * field for field. The plain shapes (`Task`, `ElectionReport`, …) are what the
 * screens render; `services/agentService.ts` is the only place that maps one
 * to the other, so a contract change stays out of the components.
 */

/* -------------------------------------------------------------------------- */
/*                                 API shapes                                 */
/* -------------------------------------------------------------------------- */

export interface NotificationPreferences {
  incidents: boolean;
  assignments: boolean;
  campaign_messages: boolean;
}

export interface ApiUser {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  last_login_at: string | null;
  notification_preferences: NotificationPreferences;
  email_verified_at: string | null;
  created_at: string;
}

export interface ApiLoginResult {
  user: ApiUser;
  token: string;
  token_type: string;
  expires_at: string | null;
}

export interface ApiCampaign {
  id: string;
  organization_id: string;
  geography_version_id: string;
  name: string;
  status: string;
  access: { role: string; can_manage: boolean; can_work: boolean };
}

export interface ApiAssignment {
  id: string;
  campaign_id: string;
  agent_membership_id: string;
  geographic_unit_id: string;
  duty: string;
  starts_at: string;
  /** Null while the assignment is active. */
  ends_at: string | null;
}

export type GeographicUnitKind = "country" | "state" | "lga" | "ward" | "polling_unit";

export interface ApiGeographicUnit {
  id: string;
  name: string;
  official_code: string;
  kind: GeographicUnitKind | string;
  /** Present on `/geography-versions/{v}/units` records, not in context. */
  parent_id?: string | null;
}

export interface ApiContextOrganization {
  organization: { id: string; name: string };
  membership: { id: string; role: string };
  campaigns: ApiCampaign[];
  assignments: ApiAssignment[];
  agent_profile: {
    phone: string | null;
    status: string;
    /** The geography the home unit belongs to. */
    geography_version_id?: string;
    home_geographic_unit_id?: string | null;
  } | null;
  home_unit: ApiGeographicUnit | null;
  stats: {
    tasks_total: number;
    tasks_completed: number;
    field_reports: number;
    polling_reports: number;
    incidents: number;
  };
}

export interface ApiAuthContext {
  user: ApiUser;
  organizations: ApiContextOrganization[];
}

export type ApiTaskStatus = "open" | "in_progress" | "completed" | "cancelled";

export interface ApiTask {
  id: string;
  campaign_id: string;
  /**
   * Null for a geographic task, which targets every agent whose active
   * assignment overlaps `geographic_unit_id` rather than one assignment.
   */
  assignment_id: string | null;
  geographic_unit_id: string | null;
  title: string;
  instructions: string | null;
  priority: "urgent" | "high" | "normal" | "medium" | "low";
  category: "opinion_poll" | "election_report" | "incident_report" | null;
  subject: string | null;
  target_count: number | null;
  status: ApiTaskStatus;
  due_at: string | null;
  completed_at: string | null;
  /** Send back as `expected_revision` on every transition. */
  revision: number;
}

export interface ApiFieldReport {
  id: string;
  task_id: string | null;
  activity_type: string;
  collection_method: string | null;
  people_reached: number | null;
  narrative: string | null;
  /** Polling unit state; election reports carry it. */
  operating_status?: string | null;
  /** The polling unit an election report was filed from. */
  geographic_unit_id?: string | null;
  review_state?: string | null;
  observed_at: string;
  received_at: string;
  client_submission_id: string;
}

export interface ApiPollingPlace {
  id: string;
  polling_occasion_id: string;
  polling_unit_id: string;
  official_code: string;
  name: string;
}

export interface ApiPollingOccasion {
  id: string;
  name: string;
  scheduled_on: string | null;
  status: string;
}

export interface ApiPollingReport {
  id: string;
  polling_place_id: string;
  polling_unit_id: string;
  task_id: string | null;
  subject: string | null;
  operating_status: string | null;
  reported_votes_cast: number | null;
  notes: string | null;
  review_state: string;
  observed_at: string;
  received_at: string;
  participation: {
    accredited_persons: number | null;
    participating_persons: number | null;
  } | null;
}

export interface ApiIncident {
  id: string;
  geographic_unit_id: string | null;
  category: string | null;
  incident_type: string | null;
  latitude: number | null;
  longitude: number | null;
  severity: string;
  description: string;
  status: string;
  occurred_at: string;
}

/** An inbox entry from `GET /campaigns/{c}/notifications`. */
export interface ApiNotification {
  id: string;
  campaign_id: string;
  incident_id: string | null;
  campaign_broadcast_id: string | null;
  assignment_id: string | null;
  title: string;
  body: string;
  /** e.g. "campaign_broadcast". */
  kind: string;
  read_at: string | null;
  created_at: string;
}

/* -------------------------------------------------------------------------- */
/*                              Agent + workspace                             */
/* -------------------------------------------------------------------------- */

export interface Agent {
  /** The user ID. */
  id: string;
  name: string;
  initials: string;
  email: string;
  phone: string | null;
  /** Display form of the assignment duty, e.g. "Field Agent". */
  role: string;
  /** Agent profile status from the organization, e.g. "active". */
  status: string;
  /** Name of the agent's home geographic unit, e.g. "Lagos State". */
  sector: string;
  stats: {
    tasksTotal: number;
    tasksCompleted: number;
    /** Field, polling and incident reports combined. */
    reports: number;
  };
  notificationPreferences: NotificationPreferences;
}

/** A campaign the agent holds an active assignment in. */
export interface WorkspaceCampaign {
  id: string;
  name: string;
  /** The agent's active assignment there; absent on older saved sessions. */
  assignmentId?: string | null;
  /** The campaign's geography, whose units its polling places use. */
  geographyVersionId?: string;
}

/** Where the agent is based, used to start the polling unit picker. */
export interface HomeUnit {
  id: string;
  name: string;
  code: string;
  kind: string;
  /** Null when the API didn't say; then it can't be matched to a campaign. */
  geographyVersionId: string | null;
}

/** The organization, campaign and assignment the agent is working under. */
export interface Workspace {
  organizationId: string;
  organizationName: string;
  membershipId: string;
  campaignId: string;
  campaignName: string;
  /** Null when the agent has campaign access but no active assignment. */
  assignmentId: string | null;
  /** Geographic unit names known from context, keyed by unit ID. */
  unitNames: Record<string, string>;
  /**
   * Every campaign the agent has tasks under, the working campaign first.
   * Missing on sessions saved before multi-campaign support; read it through
   * `workspaceCampaigns()`.
   */
  campaigns?: WorkspaceCampaign[];
  /** Missing on older saved sessions until context is re-read. */
  homeUnit?: HomeUnit | null;
}

/* -------------------------------------------------------------------------- */
/*                                    Tasks                                   */
/* -------------------------------------------------------------------------- */

export type TaskCategory = "Opinion Poll" | "Election Report" | "Incident Report";

export type TaskPriority = "Urgent" | "High" | "Normal" | "Medium" | "Low";

export type TaskStatus = "Pending" | "In Progress" | "Completed" | "Cancelled";

export interface Task {
  id: string;
  title: string;
  /** Null for a general task the admin didn't categorise. */
  category: TaskCategory | null;
  /** Display label of the subject, or null when none was set. */
  subject: string | null;
  /** The API's subject code, used to preselect the matching form. */
  subjectCode: string | null;
  priority: TaskPriority;
  status: TaskStatus;
  /** Name of the task's geographic unit, or the agent's sector. */
  location: string;
  dueAt: string | null;
  completedAt: string | null;
  instructions: string | null;
  /** Optional numeric goal, e.g. 200 voters polled. */
  target: number | null;
  /**
   * The assignment reports against this task are filed under: the task's own,
   * or for a geographic task the agent's assignment in its campaign.
   */
  assignmentId: string | null;
  /** The campaign the task belongs to; reports filed against it go here. */
  campaignId: string;
  campaignName: string;
  /** Optimistic-concurrency token; sent back on start/complete. */
  revision: number;
}

export type TaskAction = "start" | "complete";

/* -------------------------------------------------------------------------- */
/*                                   Reports                                  */
/* -------------------------------------------------------------------------- */

export type ReportType =
  | "Rally"
  | "Door-to-Door"
  | "Town Hall"
  | "Media"
  | "Distribution";

/* -------------------------------------------------------------------------- */
/*                              Election reports                              */
/* -------------------------------------------------------------------------- */

/** State of a polling unit at the moment the agent filed. */
export type PollingUnitStatus =
  | "Open"
  | "Delayed"
  | "Not opened"
  | "Closed"
  | "Suspended";

export type ReviewState = "Pending review" | "Verified" | "Rejected" | "Revoked";

/** A polling-unit return filed from the Election tab. */
export interface ElectionReport {
  id: string;
  /** One of the fixed Election Report subjects, or null for a general return. */
  subject: string | null;
  /** Polling unit code and/or name when known on this device. */
  unitLabel: string | null;
  unitStatus: PollingUnitStatus | null;
  accredited: number | null;
  votesCast: number | null;
  notes: string | null;
  /** Null when the record carries no review state (field reports may not). */
  reviewState: ReviewState | null;
  taskId: string | null;
  observedAt: string;
}

/* -------------------------------------------------------------------------- */
/*                                  Incidents                                 */
/* -------------------------------------------------------------------------- */

export type IncidentSeverity = "Critical" | "High" | "Medium" | "Low";

export type IncidentStatus = "Open" | "Escalated" | "Resolved";

export interface Incident {
  id: string;
  /** Specific allegation, or the broad category when no type was recorded. */
  subject: string;
  /** Broad category the API filed it under, e.g. "Logistics". */
  category: string | null;
  unitLabel: string | null;
  severity: IncidentSeverity;
  status: IncidentStatus;
  description: string;
  coords: { lat: number; lng: number } | null;
  occurredAt: string;
}

/* -------------------------------------------------------------------------- */
/*                                Notifications                               */
/* -------------------------------------------------------------------------- */

export interface Notice {
  id: string;
  campaignId: string;
  campaignName: string;
  /** API code, e.g. "campaign_broadcast". */
  kind: string;
  title: string;
  body: string;
  read: boolean;
  createdAt: string;
}

/* -------------------------------------------------------------------------- */
/*                                    Media                                   */
/* -------------------------------------------------------------------------- */

export type MediaKind = "image" | "video";

export interface MediaItem {
  id: string;
  kind: MediaKind;
  name: string;
  /** Bytes. */
  size: number;
  mimeType: string;
  /** Object URL for preview in this session. */
  url: string;
  /** Seconds — videos only. */
  duration?: number;
}

/** What a piece of evidence is attached to, as `/media/uploads` names it. */
export type EvidenceParent = "field_report" | "polling_report" | "incident";

/* -------------------------------------------------------------------------- */
/*                                Sync + outbox                               */
/* -------------------------------------------------------------------------- */

export type OutboxKind =
  | "field-report"
  | "polling-report"
  | "election-report"
  | "incident-report"
  | "task-transition"
  | "evidence";

export interface OutboxItem {
  id: string;
  kind: OutboxKind;
  /** Payload shape depends on `kind`; the dispatcher narrows it. */
  payload: unknown;
  createdAt: string;
  attempts: number;
  lastError?: string;
  /**
   * Set when the server rejected the item outright (validation, permission,
   * conflict). It stops retrying and waits for the agent to retry or discard.
   */
  failed?: boolean;
}

/* -------------------------------------------------------------------------- */
/*                                    Auth                                    */
/* -------------------------------------------------------------------------- */

export interface Session {
  token: string;
  /** ISO timestamp from the login response; null when the API gave none. */
  expiresAt: string | null;
  agent: Agent;
  workspace: Workspace;
}
