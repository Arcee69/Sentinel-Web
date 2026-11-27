import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormik } from "formik";
import * as Yup from "yup";
import { CircleSlash, CloudOff, Vote } from "lucide-react";
import { toast } from "sonner";
import MediaPicker from "../../components/MediaPicker";
import PageHeader from "../../components/PageHeader";
import PollingUnitPicker from "../../components/PollingUnitPicker";
import UploadProgress from "../../components/UploadProgress";
import Button from "../../components/ui/Button";
import { CheckboxField, SelectField, TextAreaField, TextField } from "../../components/ui/Field";
import { useAgent, useWorkspace } from "../../context/auth";
import { useOffline } from "../../context/offline";
import { useFieldSubmission } from "../../hooks/useFieldSubmission";
import { useTasks } from "../../hooks/useTasks";
import {
  ELECTION_SUBJECTS,
  ELECTION_SUBJECTS_NEEDING_FIGURES,
  OPERATING_STATUS_CODE,
  POLLING_UNIT_STATUSES,
  POLLING_UNIT_STATUS_STYLES,
  SUBJECT_CODE,
} from "../../lib/constants";
import { cn } from "../../lib/format";
import { isActionable } from "../../lib/tasks";
import * as service from "../../services/agentService";
import { toApiError } from "../../services/errors";
import type { ApiPollingPlace, MediaItem, PollingUnitStatus } from "../../lib/types";

/** Figures are mandatory for the subjects that exist to carry them. */
const needsFigures = (subject: string) =>
  ELECTION_SUBJECTS_NEEDING_FIGURES.includes(subject);

const normaliseCode = (value: string) => value.trim().toUpperCase();

/** Polling places only exist once an election (polling occasion) is published. */
const REPORTING_CLOSED_MESSAGE = "Reporting has not opened for this election.";

const occasionsQueryOptions = {
  queryKey: ["polling-occasions"],
  queryFn: service.fetchPollingOccasions,
  staleTime: 10 * 60_000,
};

/**
 * The lookup finds nothing until the election (polling occasion) behind the
 * campaign is published, so an empty result is usually setup, not a typo.
 */
const NO_PLACE_MESSAGE =
  "No published polling unit in this campaign has this code. If the code is right, the election may not be published yet — contact your supervisor.";

/** The agent's own unit can't be a typo, so say what's actually missing. */
const NO_PLACE_OWN_UNIT_MESSAGE =
  "Your polling unit isn't open for reports yet — the election hasn't been published for this campaign. Contact your supervisor.";

const count = Yup.number()
  .transform((value, original) => (original === "" ? undefined : value))
  .typeError("Numbers only")
  .min(0, "Can't be negative")
  .integer("Whole numbers only");

const requiredWhenFigures = (message: string) => ({
  is: (subject: string) => needsFigures(subject),
  then: (schema: Yup.NumberSchema) => schema.required(message),
  otherwise: (schema: Yup.NumberSchema) => schema.optional(),
});

const schema = Yup.object({
  subject: Yup.string().required("Pick what you're reporting"),
  unit: Yup.string()
    .trim()
    .required("Select your polling unit")
    .min(3, "Enter the full polling unit code"),
  unitStatus: Yup.string().required("Set the polling unit status"),
  accredited: count.when("subject", requiredWhenFigures("Accreditation figure required")),
  votesCast: count
    .when("subject", requiredWhenFigures("Votes cast required"))
    .test(
      "within-accredited",
      "Votes cast can't exceed accredited voters",
      function (value) {
        const raw = this.parent.accredited;
        // A blank box means "not supplied" — it must not read as zero.
        if (value === undefined || raw === "" || raw === undefined || raw === null) {
          return true;
        }

        const accredited = Number(raw);
        return !Number.isFinite(accredited) || value <= accredited;
      },
    ),
  body: Yup.string()
    .trim()
    .min(20, "Give the collation desk at least a sentence or two")
    .required("Describe what you observed"),
});

export default function SubmitElectionReport() {
  const agent = useAgent();
  const workspace = useWorkspace();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { isOnline } = useOffline();
  const [searchParams] = useSearchParams();

  const [media, setMedia] = useState<MediaItem[]>([]);
  /** The code as last committed (on blur), which is what gets looked up. */
  const [lookupCode, setLookupCode] = useState("");
  /** Guards the deep-link prefill so it can never overwrite typed input. */
  const prefilled = useRef(false);
  /** The agent chose to type the code instead of picking it. */
  const [typingCode, setTypingCode] = useState(false);

  const tasksQuery = useTasks();

  const openElectionTasks = useMemo(
    () =>
      (tasksQuery.data ?? []).filter(
        (task) => task.category === "Election Report" && isActionable(task.status),
      ),
    [tasksQuery.data],
  );
  const multiCampaign = new Set(openElectionTasks.map((t) => t.campaignId)).size > 1;

  const { mutation: submitMutation, progress } = useFieldSubmission({
    kind: "polling-report",
    sentMessage: "Election report filed — the collation desk has it",
    invalidate: [["election-reports"]],
    onDone: () => navigate("/elections", { replace: true }),
  });

  const formik = useFormik({
    initialValues: {
      taskId: searchParams.get("task") ?? "",
      subject: "",
      unit: "",
      placeId: "",
      unitStatus: "" as PollingUnitStatus | "",
      accredited: "",
      votesCast: "",
      body: "",
      complete: true,
    },
    validationSchema: schema,
    enableReinitialize: false,
    onSubmit: async (values, helpers) => {
      if (!assignmentId) {
        toast.error("You have no active assignment. Contact your supervisor.");
        return;
      }

      // The form may have been filled before the occasions check landed;
      // confirm before sending. A failed check doesn't block — only a
      // confirmed empty list does.
      if (isOnline) {
        const occasions = await queryClient.fetchQuery(occasionsQueryOptions).catch(() => null);
        if (occasions?.length === 0) {
          toast.error(REPORTING_CLOSED_MESSAGE);
          return;
        }
      }

      const code = normaliseCode(values.unit);
      let place: ApiPollingPlace | null = null;

      // Online, the code must resolve to exactly one published polling place
      // before anything is filed. Offline, it is resolved when the queue syncs.
      if (isOnline) {
        // Null when the lookup couldn't run; the queue resolves the code later.
        let matches: ApiPollingPlace[] | null;
        try {
          matches = await queryClient.fetchQuery({
            queryKey: placesKey(code),
            queryFn: () => service.lookupPollingPlaces(campaignId, code),
            staleTime: 10 * 60_000,
          });
        } catch (error) {
          const apiError = toApiError(error);
          if (!apiError.isNotFound && !apiError.isNetwork) {
            toast.error(apiError.message);
            return;
          }
          if (apiError.isNotFound) {
            helpers.setFieldError("unit", noPlaceMessage(code));
            return;
          }
          matches = null;
        }

        if (matches?.length === 0) {
          setLookupCode(code);
          helpers.setFieldError("unit", noPlaceMessage(code));
          return;
        }

        if (matches && matches.length > 1) {
          place = matches.find((m) => m.id === values.placeId) ?? null;
          if (!place) {
            setLookupCode(code);
            helpers.setFieldError("placeId", "Pick which election this report is for");
            return;
          }
        } else {
          place = matches?.[0] ?? null;
        }
      }

      const draft: service.PollingReportDraft = {
        clientSubmissionId: crypto.randomUUID(),
        idempotencyKey: crypto.randomUUID(),
        observedAt: new Date().toISOString(),
        campaignId,
        assignmentId,
        taskId: values.taskId || undefined,
        unitCode: code,
        place,
        subject: SUBJECT_CODE[values.subject],
        operatingStatus: values.unitStatus
          ? OPERATING_STATUS_CODE[values.unitStatus]
          : undefined,
        accredited: values.accredited === "" ? undefined : Number(values.accredited),
        votesCast: values.votesCast === "" ? undefined : Number(values.votesCast),
        notes: values.body.trim(),
        media,
      };

      await submitMutation
        .mutateAsync({
          draft,
          completeTaskId: values.taskId && values.complete ? values.taskId : undefined,
        })
        .catch(() => undefined);
    },
  });

  // A linked task decides where the return is filed: its own campaign and
  // assignment, which may differ from the working campaign.
  const linkedTask = openElectionTasks.find((t) => t.id === formik.values.taskId);
  const campaignId = linkedTask?.campaignId ?? workspace.campaignId;
  const assignmentId = linkedTask ? linkedTask.assignmentId : workspace.assignmentId;
  const geographyVersionId = service
    .workspaceCampaigns(workspace)
    .find((c) => c.id === campaignId)?.geographyVersionId;

  // The picker needs the geography API; offline (or on a session saved before
  // the campaign's geography was known) the agent types the code instead.
  const manualUnit = typingCode || !isOnline || !geographyVersionId;

  const homeCode = workspace.homeUnit?.code ? normaliseCode(workspace.homeUnit.code) : null;
  const noPlaceMessage = (code: string) =>
    code === homeCode ? NO_PLACE_OWN_UNIT_MESSAGE : NO_PLACE_MESSAGE;

  const { setFieldValue } = formik;
  const selectUnit = useCallback(
    (unit: { official_code: string } | null) => {
      const code = unit ? normaliseCode(unit.official_code) : "";
      void setFieldValue("unit", code);
      void setFieldValue("placeId", "");
      setLookupCode(code);
    },
    [setFieldValue],
  );

  const placesKey = (code: string) => ["polling-places", campaignId, code];

  const placesQuery = useQuery({
    queryKey: placesKey(lookupCode),
    queryFn: () => service.lookupPollingPlaces(campaignId, lookupCode),
    enabled: isOnline && lookupCode.length >= 3,
    retry: false,
    staleTime: 10 * 60_000,
  });

  const places = placesQuery.data ?? [];

  // Decides whether reporting is open at all, and names the elections apart
  // when one code matches several.
  const occasionsQuery = useQuery(occasionsQueryOptions);
  // Only a confirmed empty list closes the form; an error or no signal doesn't.
  const reportingClosed = occasionsQuery.isSuccess && occasionsQuery.data.length === 0;

  /**
   * Picking a task fills in everything the admin already told us, so the agent
   * only types what they actually went out and observed.
   */
  const linkTask = async (taskId: string) => {
    prefilled.current = true;
    await formik.setFieldValue("taskId", taskId);

    const task = openElectionTasks.find((t) => t.id === taskId);
    if (task?.subject && ELECTION_SUBJECTS.includes(task.subject)) {
      await formik.setFieldValue("subject", task.subject);
    }
  };

  // A deep link from the Election tab arrives before the task list does, so
  // the prefill waits for the fetch to land.
  const { setValues } = formik;

  useEffect(() => {
    if (prefilled.current || !tasksQuery.isSuccess) return;

    const linked = searchParams.get("task");
    if (!linked) return;

    const task = openElectionTasks.find((t) => t.id === linked);
    if (!task) return;

    prefilled.current = true;
    setValues((current) => ({
      ...current,
      taskId: task.id,
      subject:
        task.subject && ELECTION_SUBJECTS.includes(task.subject) ? task.subject : current.subject,
    }));
  }, [tasksQuery.isSuccess, openElectionTasks, searchParams, setValues]);

  const accredited = Number(formik.values.accredited);
  const votesCast = Number(formik.values.votesCast);
  const turnout =
    Number.isFinite(accredited) &&
    accredited > 0 &&
    Number.isFinite(votesCast) &&
    formik.values.votesCast !== ""
      ? Math.round((votesCast / accredited) * 100)
      : null;

  const figuresRequired = needsFigures(formik.values.subject);
  const codeIsCurrent = lookupCode !== "" && lookupCode === normaliseCode(formik.values.unit);

  const unitHint = (() => {
    if (!isOnline) return "Offline — the code is checked when this report syncs.";
    if (!codeIsCurrent) {
      return manualUnit
        ? `Your sector: ${agent.sector}. Reports are recorded against the polling unit, not the ward.`
        : undefined;
    }
    if (placesQuery.isFetching) return "Checking code…";
    if (places.length === 1) return `✓ ${places[0].name}`;
    if (places.length > 1) return `${places[0].name} — used in ${places.length} elections, pick one below.`;
    return undefined;
  })();

  const unitError =
    formik.touched.unit && formik.errors.unit
      ? formik.errors.unit
      : codeIsCurrent && placesQuery.isError
        ? toApiError(placesQuery.error).isNotFound
          ? noPlaceMessage(lookupCode)
          : toApiError(placesQuery.error).message
        : codeIsCurrent && placesQuery.isSuccess && places.length === 0
          ? noPlaceMessage(lookupCode)
          : undefined;

  const occasionName = (occasionId: string) =>
    occasionsQuery.data?.find((o) => o.id === occasionId)?.name ??
    `Election ${occasionId.slice(0, 8)}`;

  return (
    <>
      <PageHeader eyebrow="Election day" title="File Report" back="/elections" />

      <form onSubmit={formik.handleSubmit} className="space-y-5 px-4 py-5" noValidate>
        <p className="flex items-start gap-2 rounded-sm border border-primary/25 bg-primary/8 px-3 py-2.5 text-[11px] leading-snug">
          <Vote className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
          <span>
            Report only what you have seen or what the presiding officer has posted.
            Photograph the posted figures wherever you can.
          </span>
        </p>

        {reportingClosed && (
          <p
            role="status"
            className="flex items-start gap-2 rounded-sm border border-warning/30 bg-warning/10 px-3 py-2.5 text-xs font-medium leading-snug"
          >
            <CircleSlash className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
            {REPORTING_CLOSED_MESSAGE}
          </p>
        )}

        {!isOnline && !reportingClosed && (
          <p className="flex items-start gap-2 rounded-sm border border-warning/30 bg-warning/10 px-3 py-2.5 text-[11px] leading-snug">
            <CloudOff className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
            You're offline. This return and its media stay on your device and send
            automatically once you have signal.
          </p>
        )}

        {/* A disabled fieldset disables every control inside it, the submit button included. */}
        <fieldset
          disabled={reportingClosed}
          className={cn("min-w-0 space-y-5", reportingClosed && "opacity-60")}
        >
          {openElectionTasks.length > 0 && (
            <SelectField
              label="Answering an assigned task?"
              name="taskId"
              options={openElectionTasks.map((task) => ({
                value: task.id,
                label: multiCampaign ? `${task.title} · ${task.campaignName}` : task.title,
              }))}
              placeholder="Not linked to a task"
              value={formik.values.taskId}
              onChange={(event) => void linkTask(event.target.value)}
              onBlur={formik.handleBlur}
            />
          )}

          <SelectField
            label="What are you reporting?"
            name="subject"
            options={ELECTION_SUBJECTS}
            placeholder="Select a report subject"
            value={formik.values.subject}
            onChange={formik.handleChange}
            onBlur={formik.handleBlur}
            error={formik.touched.subject ? formik.errors.subject : undefined}
            required
          />

          {manualUnit ? (
            <div className="space-y-1.5">
              <TextField
                label="Polling unit code"
                name="unit"
                placeholder="e.g. NG/24/19/01/001"
                autoCapitalize="characters"
                hint={unitHint}
                value={formik.values.unit}
                onChange={(event) => {
                  formik.handleChange(event);
                  void formik.setFieldValue("placeId", "");
                }}
                onBlur={(event) => {
                  formik.handleBlur(event);
                  setLookupCode(normaliseCode(event.target.value));
                }}
                error={unitError}
                required
              />
              {typingCode && isOnline && geographyVersionId && (
                <button
                  type="button"
                  onClick={() => setTypingCode(false)}
                  className="font-mono text-[10px] font-bold uppercase tracking-widest text-primary"
                >
                  Pick from the list instead
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-1.5">
              <PollingUnitPicker
                key={geographyVersionId}
                geographyVersionId={geographyVersionId}
                homeUnit={workspace.homeUnit ?? null}
                onChange={selectUnit}
                hint={unitHint}
                error={unitError}
                onManual={() => setTypingCode(true)}
              />
              <button
                type="button"
                onClick={() => setTypingCode(true)}
                className="font-mono text-[10px] font-bold uppercase tracking-widest text-primary"
              >
                Enter the code instead
              </button>
            </div>
          )}

          {codeIsCurrent && places.length > 1 && (
            <SelectField
              label="Which election?"
              name="placeId"
              options={places.map((place) => ({
                value: place.id,
                label: occasionName(place.polling_occasion_id),
              }))}
              placeholder="Select the election"
              value={formik.values.placeId}
              onChange={formik.handleChange}
              onBlur={formik.handleBlur}
              error={formik.errors.placeId}
              required
            />
          )}

          <div className="space-y-1.5">
            <span className="font-mono text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
              Polling unit status <span className="text-destructive">*</span>
            </span>
            <div className="grid grid-cols-2 gap-2">
              {POLLING_UNIT_STATUSES.map((status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => formik.setFieldValue("unitStatus", status)}
                  aria-pressed={formik.values.unitStatus === status}
                  className={cn(
                    "rounded-sm border py-2.5 font-mono text-[10px] font-bold uppercase tracking-widest transition-colors",
                    formik.values.unitStatus === status
                      ? POLLING_UNIT_STATUS_STYLES[status]
                      : "border-border bg-surface text-muted-foreground hover:text-foreground",
                  )}
                >
                  {status}
                </button>
              ))}
            </div>
            {formik.touched.unitStatus && formik.errors.unitStatus && (
              <p className="text-[11px] font-medium text-destructive">
                {formik.errors.unitStatus}
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <TextField
              label="Accredited"
              name="accredited"
              type="number"
              inputMode="numeric"
              min={0}
              placeholder="0"
              value={formik.values.accredited}
              onChange={formik.handleChange}
              onBlur={formik.handleBlur}
              error={formik.touched.accredited ? formik.errors.accredited : undefined}
              required={figuresRequired}
            />
            <TextField
              label="Votes cast"
              name="votesCast"
              type="number"
              inputMode="numeric"
              min={0}
              placeholder="0"
              value={formik.values.votesCast}
              onChange={formik.handleChange}
              onBlur={formik.handleBlur}
              error={formik.touched.votesCast ? formik.errors.votesCast : undefined}
              required={figuresRequired}
            />
          </div>

          {turnout !== null && (
            <p className="-mt-2 font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
              Turnout: <span className="font-bold text-foreground">{turnout}%</span> of
              accredited voters
            </p>
          )}

          <TextAreaField
            label="Observations"
            name="body"
            placeholder="Opening time, queue length, party agents present, BVAS performance, and anything the collation desk should know."
            value={formik.values.body}
            onChange={formik.handleChange}
            onBlur={formik.handleBlur}
            error={formik.touched.body ? formik.errors.body : undefined}
            required
          />

          <MediaPicker
            value={media}
            onChange={setMedia}
            label="Photos of posted results"
            hint="Attach the result sheet, posted figures, or the unit itself. Evidence may show as pending while it's scanned."
          />

          {formik.values.taskId && (
            <CheckboxField
              name="complete"
              label="Mark the linked task complete"
              hint={
                isOnline
                  ? "Untick if this task needs more returns."
                  : "Offline: finish the task from its screen once this report has synced."
              }
              checked={formik.values.complete && isOnline}
              disabled={!isOnline}
              onChange={formik.handleChange}
            />
          )}

          <UploadProgress
            percent={progress}
            visible={submitMutation.isPending && media.length > 0}
          />

          <Button
            type="submit"
            size="lg"
            fullWidth
            loading={formik.isSubmitting || submitMutation.isPending}
          >
            {isOnline ? "File election report" : "Save & queue"}
          </Button>
        </fieldset>
      </form>
    </>
  );
}
