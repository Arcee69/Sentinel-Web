import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useFormik } from "formik";
import * as Yup from "yup";
import { CloudOff, Vote } from "lucide-react";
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
  POLLING_UNIT_STATUSES,
  POLLING_UNIT_STATUS_STYLES,
} from "../../lib/constants";
import { cn } from "../../lib/format";
import { isActionable } from "../../lib/tasks";
import * as service from "../../services/agentService";
import type { MediaItem, PollingUnitStatus } from "../../lib/types";

/** Figures are mandatory for the subjects that exist to carry them. */
const needsFigures = (subject: string) =>
  ELECTION_SUBJECTS_NEEDING_FIGURES.includes(subject);

const normaliseCode = (value: string) => value.trim().toUpperCase();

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

interface PickedUnit {
  id: string;
  official_code: string;
  name: string;
}

/**
 * Files an election report as a campaign field report
 * (`POST /campaigns/{c}/field-reports`, `activity_type: election_report`).
 * It needs no published polling place, so it is never blocked on one.
 */
export default function SubmitElectionReport() {
  const agent = useAgent();
  const workspace = useWorkspace();
  const navigate = useNavigate();
  const { isOnline } = useOffline();
  const [searchParams] = useSearchParams();

  const [media, setMedia] = useState<MediaItem[]>([]);
  /** Guards the deep-link prefill so it can never overwrite typed input. */
  const prefilled = useRef(false);
  /** The agent chose to type the code instead of picking it. */
  const [typingCode, setTypingCode] = useState(false);
  /** The unit chosen in the picker; its ID goes with the report. */
  const [pickedUnit, setPickedUnit] = useState<PickedUnit | null>(null);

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
    kind: "election-report",
    sentMessage: "Election report filed — the collation desk has it",
    invalidate: [["election-reports"]],
    onDone: () => navigate("/elections", { replace: true }),
  });

  const formik = useFormik({
    initialValues: {
      taskId: searchParams.get("task") ?? "",
      subject: "",
      unit: "",
      unitStatus: "" as PollingUnitStatus | "",
      accredited: "",
      votesCast: "",
      body: "",
      complete: true,
    },
    validationSchema: schema,
    enableReinitialize: false,
    onSubmit: async (values) => {
      if (!assignmentId) {
        toast.error("You have no active assignment. Contact your supervisor.");
        return;
      }

      const code = normaliseCode(values.unit);
      // The picked unit only counts if the code wasn't edited by hand since.
      const picked =
        pickedUnit && normaliseCode(pickedUnit.official_code) === code ? pickedUnit : null;

      const draft: service.ElectionReportDraft = {
        clientSubmissionId: crypto.randomUUID(),
        observedAt: new Date().toISOString(),
        campaignId,
        assignmentId,
        taskId: values.taskId || undefined,
        subject: values.subject,
        unitCode: code,
        unitId: picked?.id,
        unitName: picked?.name,
        unitStatus: values.unitStatus || undefined,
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

  const { setFieldValue } = formik;
  const selectUnit = useCallback(
    (unit: PickedUnit | null) => {
      setPickedUnit(unit);
      void setFieldValue("unit", unit ? normaliseCode(unit.official_code) : "");
    },
    [setFieldValue],
  );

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

  const unitHint = manualUnit
    ? `Your sector: ${agent.sector}. Reports are recorded against the polling unit, not the ward.`
    : undefined;
  const unitError = formik.touched.unit ? formik.errors.unit : undefined;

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

        {!isOnline && (
          <p className="flex items-start gap-2 rounded-sm border border-warning/30 bg-warning/10 px-3 py-2.5 text-[11px] leading-snug">
            <CloudOff className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
            You're offline. This return and its media stay on your device and send
            automatically once you have signal.
          </p>
        )}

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
              onChange={formik.handleChange}
              onBlur={formik.handleBlur}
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
      </form>
    </>
  );
}
