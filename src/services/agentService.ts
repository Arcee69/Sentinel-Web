import { API } from "./api";
import apiInstance from "./instance";
import { ApiError, toApiError } from "./errors";
import { getAllPages, getMethod, patchMethod, postMethod } from "./requests";
import {
  CATEGORY_LABEL,
  COLLECTION_METHOD_CODE,
  INCIDENT_STATUS_LABEL,
  OPERATING_STATUS_CODE,
  OPERATING_STATUS_LABEL,
  PRIORITY_LABEL,
  REVIEW_STATE_LABEL,
  TASK_STATUS_LABEL,
  humanize,
  subjectLabel,
} from "../lib/constants";
import { initialsOf } from "../lib/format";
import { forgetMedia, mediaBlob } from "../lib/media";
import { placeLabel, rememberPlace } from "../lib/places";
import type {
  Agent,
  ApiAuthContext,
  ApiFieldReport,
  ApiGeographicUnit,
  ApiIncident,
  ApiLoginResult,
  ApiNotification,
  ApiPollingPlace,
  ApiPollingReport,
  ApiTask,
  ElectionReport,
  EvidenceParent,
  Incident,
  IncidentSeverity,
  MediaItem,
  Notice,
  NotificationPreferences,
  PollingUnitStatus,
  ReportType,
  Session,
  Task,
  TaskAction,
  Workspace,
  WorkspaceCampaign,
} from "../lib/types";

/**
 * The one place screens talk to the backend.
 *
 * Every response is `{ success, message, data, meta }`; the helpers in
 * `./requests` return the envelope and this file maps `data` into the shapes
 * in `lib/types`. All IDs come from `/auth/context` and earlier responses —
 * never from display names.
 */

/** Reports progress while media uploads, 0–100. */
export type ProgressHandler = (percent: number) => void;

const DEVICE_NAME = "Sentinel Connect PWA";

/* -------------------------------------------------------------------------- */
/*                               Auth + context                               */
/* -------------------------------------------------------------------------- */

function titleCase(code: string): string {
  return humanize(code).replace(/\b\w/g, (letter) => letter.toUpperCase());
}

/**
 * The production campaign, from `VITE_PRIMARY_CAMPAIGN_ID`. It outranks a
 * campaign remembered from an earlier session, so agents move onto it as soon
 * as they're added to it instead of staying on an old mock campaign.
 */
const PRIMARY_CAMPAIGN_ID = import.meta.env.VITE_PRIMARY_CAMPAIGN_ID?.trim() || undefined;

/**
 * Picks the campaign this app works under: one the agent `can_work`, with an
 * active assignment if they have one. The configured primary campaign wins;
 * otherwise `preferredCampaignId` keeps the same campaign across refreshes.
 */
export function resolveWorkspace(
  context: ApiAuthContext,
  preferredCampaignId?: string,
): { agent: Agent; workspace: Workspace } | null {
  const candidates = context.organizations.flatMap((org) =>
    org.campaigns
      .filter((campaign) => campaign.access.can_work)
      .map((campaign) => ({
        org,
        campaign,
        assignment:
          org.assignments.find((a) => a.campaign_id === campaign.id && a.ends_at === null) ??
          null,
      })),
  );

  const score = (c: (typeof candidates)[number]) =>
    (c.campaign.id === PRIMARY_CAMPAIGN_ID ? 8 : 0) +
    (c.campaign.id === preferredCampaignId ? 4 : 0) +
    (c.assignment ? 2 : 0) +
    (c.campaign.status === "active" ? 1 : 0);

  const chosen = [...candidates].sort((a, b) => score(b) - score(a))[0];
  if (!chosen) return null;

  const { org, campaign, assignment } = chosen;
  const { user } = context;

  const unitNames: Record<string, string> = {};
  if (org.home_unit) unitNames[org.home_unit.id] = org.home_unit.name;

  // Tasks hang off assignments, so only campaigns with an active one can have
  // any. The working campaign leads even without one.
  const campaigns: WorkspaceCampaign[] = [
    {
      id: campaign.id,
      name: campaign.name,
      assignmentId: assignment?.id ?? null,
      geographyVersionId: campaign.geography_version_id,
    },
  ];
  for (const c of candidates) {
    if (c.assignment && !campaigns.some((known) => known.id === c.campaign.id)) {
      campaigns.push({
        id: c.campaign.id,
        name: c.campaign.name,
        assignmentId: c.assignment.id,
        geographyVersionId: c.campaign.geography_version_id,
      });
    }
  }

  return {
    agent: {
      id: user.id,
      name: user.name,
      initials: initialsOf(user.name),
      email: user.email,
      phone: user.phone ?? org.agent_profile?.phone ?? null,
      role: assignment ? titleCase(assignment.duty) : titleCase(campaign.access.role),
      status: org.agent_profile?.status ?? "active",
      sector: org.home_unit?.name ?? org.organization.name,
      stats: {
        tasksTotal: org.stats.tasks_total,
        tasksCompleted: org.stats.tasks_completed,
        reports: org.stats.field_reports + org.stats.polling_reports + org.stats.incidents,
      },
      notificationPreferences: user.notification_preferences,
    },
    workspace: {
      organizationId: org.organization.id,
      organizationName: org.organization.name,
      membershipId: org.membership.id,
      campaignId: campaign.id,
      campaignName: campaign.name,
      assignmentId: assignment?.id ?? null,
      unitNames,
      campaigns,
      homeUnit: org.home_unit
        ? {
            id: org.home_unit.id,
            name: org.home_unit.name,
            code: org.home_unit.official_code,
            kind: org.home_unit.kind,
            geographyVersionId: org.agent_profile?.geography_version_id ?? null,
          }
        : null,
    },
  };
}

/* -------------------------------------------------------------------------- */
/*                                  Geography                                 */
/* -------------------------------------------------------------------------- */

/**
 * The units directly below `parentId` (or the root units when null), sorted by
 * official code. The geography API is hierarchical: there is no flat search,
 * so pickers walk it one level at a time.
 */
export async function fetchGeographyUnits(
  geographyVersionId: string,
  parentId: string | null,
): Promise<ApiGeographicUnit[]> {
  const units = await getAllPages<ApiGeographicUnit>(API.geography.units(geographyVersionId), {
    parent_id: parentId ?? undefined,
  });
  return units.sort((a, b) =>
    a.official_code.localeCompare(b.official_code, undefined, { numeric: true }),
  );
}

export async function fetchContext(token?: string): Promise<ApiAuthContext> {
  const res = await getMethod<ApiAuthContext>(
    API.auth.context,
    undefined,
    token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
  );
  return res.data;
}

export async function login(email: string, password: string): Promise<Session> {
  const { data } = await postMethod<ApiLoginResult>(API.auth.login, {
    email,
    password,
    device_name: DEVICE_NAME,
  });

  const resolved = resolveWorkspace(await fetchContext(data.token));

  if (!resolved) {
    // A manager or observer signed in to the field app: don't leave a live token behind.
    await logout(data.token);
    throw new ApiError({
      status: 403,
      message:
        "This account has no field assignment. Managers and admins use the Sentinel back office.",
    });
  }

  return { token: data.token, expiresAt: data.expires_at, ...resolved };
}

/** Pass the token explicitly when the local session is cleared at the same time. */
export async function logout(token?: string): Promise<void> {
  // A failed logout shouldn't trap the agent in a session they've left.
  await postMethod(
    API.auth.logout,
    undefined,
    token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
  ).catch(() => undefined);
}

/** Always resolves with the same neutral acknowledgement, whether or not the account exists. */
export async function requestPasswordReset(email: string): Promise<void> {
  await postMethod(API.auth.forgotPassword, { email });
}

export async function resetPassword(payload: {
  email: string;
  token: string;
  password: string;
  password_confirmation: string;
}): Promise<void> {
  await postMethod(API.auth.resetPassword, payload);
}

export async function updateNotificationPreferences(
  patch: Partial<NotificationPreferences>,
): Promise<NotificationPreferences> {
  const res = await patchMethod<NotificationPreferences>(API.auth.notificationPreferences, patch);
  return res.data;
}

/** Field presence check-in for the active assignment. */
export async function heartbeat(assignmentId: string): Promise<void> {
  await postMethod(API.assignment.heartbeat(assignmentId), {});
}

/* -------------------------------------------------------------------------- */
/*                                    Tasks                                   */
/* -------------------------------------------------------------------------- */

/** The agent's campaigns, falling back to the working one for older sessions. */
export function workspaceCampaigns(workspace: Workspace): WorkspaceCampaign[] {
  return workspace.campaigns?.length
    ? workspace.campaigns
    : [{ id: workspace.campaignId, name: workspace.campaignName }];
}

function mapTask(task: ApiTask, workspace: Workspace): Task {
  const fallbackArea = Object.values(workspace.unitNames)[0] ?? "Assigned area";
  const campaign = workspaceCampaigns(workspace).find((c) => c.id === task.campaign_id);

  return {
    id: task.id,
    title: task.title,
    category: task.category ? (CATEGORY_LABEL[task.category] ?? null) : null,
    subject: subjectLabel(task.subject),
    subjectCode: task.subject,
    priority: PRIORITY_LABEL[task.priority] ?? "Medium",
    status: TASK_STATUS_LABEL[task.status] ?? "Pending",
    location:
      (task.geographic_unit_id &&
        (workspace.unitNames[task.geographic_unit_id] ?? placeLabel(task.geographic_unit_id))) ||
      fallbackArea,
    dueAt: task.due_at,
    completedAt: task.completed_at,
    instructions: task.instructions,
    target: task.target_count,
    assignmentId:
      task.assignment_id ??
      campaign?.assignmentId ??
      (task.campaign_id === workspace.campaignId ? workspace.assignmentId : null),
    campaignId: task.campaign_id,
    campaignName: campaign?.name ?? "Campaign",
    revision: task.revision,
  };
}

export async function fetchTasks(workspace: Workspace, campaignId: string): Promise<Task[]> {
  const tasks = await getAllPages<ApiTask>(API.campaign.tasks(campaignId));
  return tasks.map((task) => mapTask(task, workspace));
}

export async function fetchTask(id: string, workspace: Workspace): Promise<Task> {
  const res = await getMethod<ApiTask>(API.task.show(id));
  return mapTask(res.data, workspace);
}

export async function transitionTask(
  taskId: string,
  action: TaskAction,
  expectedRevision: number,
): Promise<ApiTask> {
  const url = action === "start" ? API.task.start(taskId) : API.task.complete(taskId);
  const res = await postMethod<ApiTask>(url, { expected_revision: expectedRevision });
  return res.data;
}

/**
 * Completes a task from whatever state it is in. A pending task is started
 * first, carrying the revision forward, since the API moves one step at a time.
 */
export async function completeTask(task: Pick<Task, "id" | "status" | "revision">): Promise<void> {
  let revision = task.revision;
  if (task.status === "Pending") {
    revision = (await transitionTask(task.id, "start", revision)).revision;
  }
  await transitionTask(task.id, "complete", revision);
}

/**
 * Closes out a task after the agent filed against it, unless it's already
 * done — the server may complete it from the submission itself.
 */
export async function completeTaskIfOpen(taskId: string, workspace: Workspace): Promise<void> {
  const task = await fetchTask(taskId, workspace);
  if (task.status === "Pending" || task.status === "In Progress") await completeTask(task);
}

/* -------------------------------------------------------------------------- */
/*                                  Evidence                                  */
/* -------------------------------------------------------------------------- */

/**
 * The parent record exists but some attachments didn't reach the server.
 * Callers queue `remaining` as an evidence job rather than refiling the parent.
 */
export class EvidencePendingError extends Error {
  readonly parent: EvidenceParent;
  readonly parentId: string;
  readonly remaining: MediaItem[];
  readonly uploadError: ApiError;

  constructor(parent: EvidenceParent, parentId: string, remaining: MediaItem[], cause: unknown) {
    super("Report filed, but some attachments haven't uploaded yet.");
    this.name = "EvidencePendingError";
    this.parent = parent;
    this.parentId = parentId;
    this.remaining = remaining;
    this.uploadError = toApiError(cause);
  }
}

export interface EvidenceJob {
  parent: EvidenceParent;
  parentId: string;
  media: MediaItem[];
}

/**
 * Uploads each file as its own `/media/uploads` request, in order. Uploaded
 * files may still be pending scanning/review server-side.
 */
export async function uploadEvidence(
  job: EvidenceJob,
  onProgress?: ProgressHandler,
): Promise<void> {
  const total = job.media.reduce((sum, item) => sum + item.size, 0) || 1;
  let sent = 0;

  for (const [index, item] of job.media.entries()) {
    try {
      const form = new FormData();
      form.append("parent_type", job.parent);
      form.append("parent_id", job.parentId);
      form.append("file", await mediaBlob(item), item.name);

      await apiInstance.post(API.media.uploads, form, {
        // Video on a weak signal takes a while; don't cut it off at the default.
        timeout: 10 * 60_000,
        onUploadProgress: (event) => {
          onProgress?.(Math.min(100, Math.round(((sent + event.loaded) / total) * 100)));
        },
      });

      sent += item.size;
      void forgetMedia(item.id);
    } catch (error) {
      throw new EvidencePendingError(job.parent, job.parentId, job.media.slice(index), error);
    }
  }

  onProgress?.(100);
}

/* -------------------------------------------------------------------------- */
/*                                Field reports                               */
/* -------------------------------------------------------------------------- */

/** Everything needed to (re)send a task report, captured when the agent filed it. */
export interface FieldReportDraft {
  clientSubmissionId: string;
  observedAt: string;
  campaignId: string;
  assignmentId: string;
  taskId: string;
  method: ReportType;
  narrative: string;
  peopleReached?: number;
  media: MediaItem[];
}

export async function submitFieldReport(
  draft: FieldReportDraft,
  onProgress?: ProgressHandler,
): Promise<ApiFieldReport> {
  const { data: report } = await postMethod<ApiFieldReport>(
    API.campaign.fieldReports(draft.campaignId),
    {
      assignment_id: draft.assignmentId,
      task_id: draft.taskId,
      activity_type: "task_note",
      collection_method: COLLECTION_METHOD_CODE[draft.method],
      people_reached: draft.peopleReached,
      narrative: draft.narrative,
      observed_at: draft.observedAt,
      client_submission_id: draft.clientSubmissionId,
    },
  );

  await uploadEvidence({ parent: "field_report", parentId: report.id, media: draft.media }, onProgress);
  return report;
}

/* -------------------------------------------------------------------------- */
/*                              Election reports                              */
/* -------------------------------------------------------------------------- */

/** Every published polling place in the campaign matching an official code. */
export async function lookupPollingPlaces(
  campaignId: string,
  code: string,
): Promise<ApiPollingPlace[]> {
  const res = await getMethod<ApiPollingPlace[]>(API.campaign.pollingPlaces(campaignId), { code });
  for (const place of res.data) {
    rememberPlace(place.polling_unit_id, { code: place.official_code, name: place.name });
  }
  return res.data;
}

export interface PollingReportDraft {
  clientSubmissionId: string;
  /** Sent as `Idempotency-Key`; reused with the identical body on every retry. */
  idempotencyKey: string;
  observedAt: string;
  campaignId: string;
  assignmentId: string;
  taskId?: string;
  /** The code the agent typed; resolved at send time when `place` is unset (offline). */
  unitCode: string;
  place: ApiPollingPlace | null;
  subject: string;
  operatingStatus?: string;
  accredited?: number;
  votesCast?: number;
  notes: string;
  media: MediaItem[];
}

async function resolvePlace(draft: PollingReportDraft): Promise<ApiPollingPlace> {
  if (draft.place) return draft.place;

  const matches = await lookupPollingPlaces(draft.campaignId, draft.unitCode);
  if (matches.length === 1) return matches[0];

  throw new ApiError({
    status: 422,
    message:
      matches.length === 0
        ? `No published polling unit matches ${draft.unitCode}.`
        : `${draft.unitCode} matches more than one polling occasion. File it again and pick one.`,
  });
}

export async function submitPollingReport(
  draft: PollingReportDraft,
  onProgress?: ProgressHandler,
): Promise<ApiPollingReport> {
  const place = await resolvePlace(draft);

  const { data: report } = await postMethod<ApiPollingReport>(
    API.pollingPlace.reports(place.id),
    {
      campaign_id: draft.campaignId,
      assignment_id: draft.assignmentId,
      client_submission_id: draft.clientSubmissionId,
      observed_at: draft.observedAt,
      task_id: draft.taskId,
      subject: draft.subject,
      operating_status: draft.operatingStatus,
      reported_votes_cast: draft.votesCast,
      participation:
        draft.accredited === undefined
          ? undefined
          : { accredited_persons: draft.accredited, collection_method: "field_observation" },
      notes: draft.notes,
    },
    { headers: { "Idempotency-Key": draft.idempotencyKey } },
  );

  rememberPlace(report.polling_unit_id, { code: place.official_code, name: place.name });
  await uploadEvidence({ parent: "polling_report", parentId: report.id, media: draft.media }, onProgress);
  return report;
}

/* ---------------------- Election reports as field reports --------------------- */

/**
 * Election reports are filed as field reports (`activity_type:
 * election_report`), not against a polling place, so they don't wait on a
 * published polling occasion. The field-report contract has no slots for the
 * subject or figures, so they lead the narrative as labelled lines — readable
 * on the back office, and parsed back for the Elections list.
 */
const ELECTION_ACTIVITY = "election_report";

const NARRATIVE_KEYS = {
  subject: "Election report",
  unit: "Polling unit",
  status: "Polling unit status",
  accredited: "Accredited voters",
  votesCast: "Votes cast",
} as const;

export interface ElectionReportDraft {
  clientSubmissionId: string;
  observedAt: string;
  campaignId: string;
  assignmentId: string;
  taskId?: string;
  /** Display label of the subject, e.g. "Votes cast at the ward". */
  subject: string;
  unitCode: string;
  /** Known when the unit was picked from the list; typed codes have none. */
  unitId?: string;
  unitName?: string;
  unitStatus?: PollingUnitStatus;
  accredited?: number;
  votesCast?: number;
  notes: string;
  media: MediaItem[];
}

function electionNarrative(draft: ElectionReportDraft): string {
  const unit = draft.unitName ? `${draft.unitCode} · ${draft.unitName}` : draft.unitCode;
  const lines = [
    `${NARRATIVE_KEYS.subject}: ${draft.subject}`,
    `${NARRATIVE_KEYS.unit}: ${unit}`,
    draft.unitStatus && `${NARRATIVE_KEYS.status}: ${draft.unitStatus}`,
    draft.accredited !== undefined && `${NARRATIVE_KEYS.accredited}: ${draft.accredited}`,
    draft.votesCast !== undefined && `${NARRATIVE_KEYS.votesCast}: ${draft.votesCast}`,
  ].filter(Boolean);
  return `${lines.join("\n")}\n\n${draft.notes}`;
}

export async function submitElectionReport(
  draft: ElectionReportDraft,
  onProgress?: ProgressHandler,
): Promise<ApiFieldReport> {
  const { data: report } = await postMethod<ApiFieldReport>(
    API.campaign.fieldReports(draft.campaignId),
    {
      assignment_id: draft.assignmentId,
      task_id: draft.taskId,
      activity_type: ELECTION_ACTIVITY,
      operating_status: draft.unitStatus ? OPERATING_STATUS_CODE[draft.unitStatus] : undefined,
      geographic_unit_id: draft.unitId,
      narrative: electionNarrative(draft),
      observed_at: draft.observedAt,
      client_submission_id: draft.clientSubmissionId,
    },
  );

  if (draft.unitId) rememberPlace(draft.unitId, { code: draft.unitCode, name: draft.unitName });
  await uploadEvidence({ parent: "field_report", parentId: report.id, media: draft.media }, onProgress);
  return report;
}

/** Splits our labelled header lines from the agent's own notes. */
function parseElectionNarrative(narrative: string) {
  const [head, ...rest] = narrative.split(/\n\s*\n/);
  const fields: Record<string, string> = {};
  for (const line of head.split("\n")) {
    const at = line.indexOf(": ");
    if (at > 0) fields[line.slice(0, at)] = line.slice(at + 2).trim();
  }
  // Not one of ours (filed elsewhere): show it whole.
  if (!(NARRATIVE_KEYS.subject in fields)) return { fields: {}, notes: narrative };
  return { fields, notes: rest.join("\n\n").trim() };
}

const toCount = (value: string | undefined) => {
  const n = value === undefined ? NaN : Number(value);
  return Number.isFinite(n) ? n : null;
};

function mapElectionFieldReport(report: ApiFieldReport): ElectionReport {
  const { fields, notes } = parseElectionNarrative(report.narrative ?? "");
  return {
    id: report.id,
    subject: fields[NARRATIVE_KEYS.subject] ?? null,
    unitLabel: fields[NARRATIVE_KEYS.unit] ?? placeLabel(report.geographic_unit_id ?? null),
    unitStatus: report.operating_status
      ? (OPERATING_STATUS_LABEL[report.operating_status] ?? null)
      : ((fields[NARRATIVE_KEYS.status] as PollingUnitStatus | undefined) ?? null),
    accredited: toCount(fields[NARRATIVE_KEYS.accredited]),
    votesCast: toCount(fields[NARRATIVE_KEYS.votesCast]),
    notes: notes || null,
    reviewState: report.review_state ? (REVIEW_STATE_LABEL[report.review_state] ?? null) : null,
    taskId: report.task_id,
    observedAt: report.observed_at,
  };
}

/** The agent's election reports across the given campaigns, newest first. */
export async function fetchElectionReports(campaignIds: string[]): Promise<ElectionReport[]> {
  const perCampaign = await Promise.all(
    campaignIds.map((id) => getAllPages<ApiFieldReport>(API.campaign.fieldReports(id))),
  );
  return perCampaign
    .flat()
    .filter((report) => report.activity_type === ELECTION_ACTIVITY)
    .map(mapElectionFieldReport)
    .sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt));
}

/* -------------------------------------------------------------------------- */
/*                                  Incidents                                 */
/* -------------------------------------------------------------------------- */

export interface IncidentDraft {
  clientSubmissionId: string;
  occurredAt: string;
  campaignId: string;
  /** API `incident_type` code. */
  incidentType: string;
  severity: IncidentSeverity;
  unitCode: string;
  description: string;
  coords?: { lat: number; lng: number };
  media: MediaItem[];
}

export async function submitIncident(
  draft: IncidentDraft,
  onProgress?: ProgressHandler,
): Promise<ApiIncident> {
  const { data: incident } = await postMethod<ApiIncident>(
    API.campaign.incidents(draft.campaignId),
    {
      polling_unit_code: draft.unitCode,
      incident_type: draft.incidentType,
      severity: draft.severity.toLowerCase(),
      description: draft.description,
      occurred_at: draft.occurredAt,
      client_submission_id: draft.clientSubmissionId,
      // Latitude and longitude travel together or not at all.
      latitude: draft.coords?.lat,
      longitude: draft.coords?.lng,
    },
  );

  rememberPlace(incident.geographic_unit_id, { code: draft.unitCode });
  await uploadEvidence({ parent: "incident", parentId: incident.id, media: draft.media }, onProgress);
  return incident;
}

function mapIncident(incident: ApiIncident): Incident {
  const severity = humanize(incident.severity) as IncidentSeverity;

  return {
    id: incident.id,
    subject:
      subjectLabel(incident.incident_type) ??
      (incident.category ? `${humanize(incident.category)} incident` : "Incident"),
    category: incident.category ? humanize(incident.category) : null,
    unitLabel: placeLabel(incident.geographic_unit_id),
    severity,
    status: INCIDENT_STATUS_LABEL[incident.status] ?? "Open",
    description: incident.description,
    coords:
      incident.latitude != null && incident.longitude != null
        ? { lat: incident.latitude, lng: incident.longitude }
        : null,
    occurredAt: incident.occurred_at,
  };
}

export async function fetchIncidents(campaignId: string): Promise<Incident[]> {
  const incidents = await getAllPages<ApiIncident>(API.campaign.incidents(campaignId));
  return incidents.map(mapIncident);
}

/* -------------------------------------------------------------------------- */
/*                                Notifications                               */
/* -------------------------------------------------------------------------- */

/**
 * One campaign's inbox. The API has no push: messages only appear when this is
 * fetched, so `useNotices` polls it. A broadcast lands here once the desk
 * publishes it (creating one isn't enough).
 */
export async function fetchNotices(campaign: WorkspaceCampaign): Promise<Notice[]> {
  const notices = await getAllPages<ApiNotification>(
    API.campaign.notifications(campaign.id),
    undefined,
    4,
  );
  return notices.map((notice) => ({
    id: notice.id,
    campaignId: notice.campaign_id ?? campaign.id,
    campaignName: campaign.name,
    kind: notice.kind,
    title: notice.title,
    body: notice.body,
    read: notice.read_at !== null,
    createdAt: notice.created_at,
  }));
}

/** Safe to repeat. */
export async function markNoticeRead(id: string): Promise<void> {
  await postMethod(API.notification.read(id));
}
