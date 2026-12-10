import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../api/client";
import type { AcmgTier, CaseInfo, ClassifiedVariant, DraftReport, ReviewStatusResponse } from "../api/types";
import { AcmgChip } from "../components/AcmgChip";
import { DecisionBadge } from "../components/StatusBadge";

export function Worklist() {
  const [caseInfo, setCaseInfo] = useState<CaseInfo | null>(null);
  const [report, setReport] = useState<DraftReport | null>(null);
  const [review, setReview] = useState<ReviewStatusResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const view: WorklistView = searchParams.get("view") === "all" ? "all" : "review";
  const tierParam = searchParams.get("tier");
  const tierFilter = TIER_ORDER.includes(tierParam as AcmgTier) ? (tierParam as AcmgTier) : null;

  useEffect(() => {
    Promise.all([api.getCase(), api.getReport(), api.getReview()])
      .then(([c, r, rv]) => {
        setCaseInfo(c);
        setReport(r);
        setReview(rv);
      })
      .catch((err) => setError(err.message));
  }, []);

  if (error) return <ErrorPanel message={error} />;
  if (!caseInfo || !report || !review) return <LoadingPanel />;

  return (
    <div className="w-full max-w-[1400px] mx-auto px-8 py-6 flex flex-col gap-6">
      <div className="bg-surface-container-lowest shadow-sm p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-baseline gap-3">
          <h1 className="font-headline text-headline-md text-primary tracking-tight">Variants Requiring Review</h1>
          <span className="font-genomic text-caption text-on-surface-variant">
            Sample: {caseInfo.sampleId} • {caseInfo.region} ({caseInfo.assembly})
          </span>
        </div>
        <div className="flex items-center gap-2 font-genomic text-caption text-on-surface-variant">
          <span>{caseInfo.variantCaller} via {caseInfo.pipeline}</span>
          <span>•</span>
          <span>{report.totalVariantsReviewed} variants annotated</span>
        </div>
      </div>

      <p className="font-ui text-ui-body-md text-on-surface-variant bg-surface-container-low border-l-2 border-secondary p-3">
        {caseInfo.sampleDescription}. Annotated with {caseInfo.annotationTool}, cross-referenced against{" "}
        {caseInfo.clinvarSource}. AI drafts written by {caseInfo.aiModel}.
      </p>

      <div className="flex items-center gap-4">
        <SummaryStat label="Significant (drafted)" value={report.significantVariantCount} />
        <SummaryStat label="Reviewed" value={Object.keys(review.state.decisions).length} />
        <SummaryStat
          label="Not drafted"
          value={report.nonSignificantSummary.count}
          detail={formatTierBreakdown(report.nonSignificantSummary.byTier)}
          tone="muted"
        />
        <SummaryStat
          label="Approval status"
          value={review.state.approval ? "Approved" : "Pending"}
          tone={review.state.approval ? "approved" : "pending"}
        />
      </div>

      <ViewSwitch
        view={view}
        draftedCount={report.drafts.length}
        totalCount={report.totalVariantsReviewed}
        onChange={(v) => setSearchParams(v === "all" ? { view: "all" } : {})}
      />

      {view === "review" ? (
        <DraftedTable report={report} review={review} />
      ) : (
        <AllVariantsTable
          report={report}
          review={review}
          tierFilter={tierFilter}
          onTierFilter={(t) => setSearchParams(t ? { view: "all", tier: t } : { view: "all" })}
        />
      )}
    </div>
  );
}

type WorklistView = "review" | "all";

function ViewSwitch({
  view,
  draftedCount,
  totalCount,
  onChange,
}: {
  view: WorklistView;
  draftedCount: number;
  totalCount: number;
  onChange: (v: WorklistView) => void;
}) {
  const options: { value: WorklistView; label: string; hint: string }[] = [
    { value: "review", label: `Needs review (${draftedCount})`, hint: "Variants with an AI draft awaiting a reviewer decision" },
    { value: "all", label: `All variants (${totalCount})`, hint: "Every annotated variant with its tier and population frequency" },
  ];
  return (
    <div role="tablist" aria-label="Worklist view" className="flex items-end gap-0 border-b border-hairline">
      {options.map((o) => {
        const active = o.value === view;
        return (
          <button
            key={o.value}
            role="tab"
            aria-selected={active}
            title={o.hint}
            onClick={() => onChange(o.value)}
            className={`px-4 py-2 -mb-px font-ui text-ui-label-bold uppercase tracking-wider border-b-2 transition-colors ${
              active
                ? "border-secondary text-primary bg-surface-container-lowest"
                : "border-transparent text-on-surface-variant hover:text-primary hover:bg-surface-container-low"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function ReviewLink({ variantKey }: { variantKey: string }) {
  return (
    <Link
      to={`/variant/${encodeURIComponent(variantKey)}`}
      className="inline-flex items-center gap-1 px-3 py-1.5 bg-surface-container hover:bg-surface-container-high text-primary font-ui text-ui-label-bold uppercase tracking-wider transition-colors"
    >
      Review
    </Link>
  );
}

function DraftedTable({ report, review }: { report: DraftReport; review: ReviewStatusResponse }) {
  return (
    <div className="w-full bg-surface-container-lowest shadow-sm overflow-x-auto">
      <table className="w-full border-collapse text-left">
        <thead>
          <tr className="bg-primary text-on-primary font-ui text-ui-label-bold uppercase tracking-wider">
            <th className="py-2.5 px-3">Gene</th>
            <th className="py-2.5 px-3">Variant</th>
            <th className="py-2.5 px-3">Consequence</th>
            <th className="py-2.5 px-3 text-center">ACMG (simplified/ClinVar)</th>
            <th className="py-2.5 px-3">Review Status</th>
            <th className="py-2.5 px-3 text-right">Action</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-hairline-soft font-ui text-ui-body-md">
          {report.drafts.map((d) => {
            const key = `${d.chrom}:${d.pos}`;
            const decision = review.state.decisions[key];
            return (
              <tr key={key} className="hover:bg-surface-container-low transition-colors">
                <td className="py-2 px-3 align-top font-ui-label-bold text-primary font-semibold">{d.gene ?? "—"}</td>
                <td className="py-2 px-3 align-top">
                  <div className="font-genomic text-code-genomic text-primary">{d.hgvsc ?? d.chrom + ":" + d.pos}</div>
                  <div className="font-genomic text-code-genomic-sm text-on-surface-variant">{d.hgvsp}</div>
                </td>
                <td className="py-2 px-3 align-top text-on-surface-variant">{d.consequence}</td>
                <td className="py-2 px-3 align-top text-center">
                  <AcmgChip tier={d.tier} />
                </td>
                <td className="py-2 px-3 align-top">
                  <DecisionBadge decision={decision?.decision ?? null} />
                </td>
                <td className="py-2 px-3 align-top text-right">
                  <ReviewLink variantKey={key} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// "dbSNP rs13042390 (GnomAD_genomes)" -> "gnomAD genomes · rs13042390"
const STUDY_LABELS: Record<string, string> = {
  GnomAD_genomes: "gnomAD genomes",
  GnomAD_exomes: "gnomAD exomes",
  TOPMED: "TOPMed",
  ALFA: "ALFA",
  "1000Genomes_30X": "1000 Genomes (30x)",
  "1000Genomes": "1000 Genomes",
};

function describeAfSource(source: string | null | undefined): string | null {
  if (!source) return null;
  const m = /^dbSNP (rs\d+) \(([^)]+)\)$/.exec(source);
  if (!m) return source;
  return `${STUDY_LABELS[m[2]] ?? m[2]} · ${m[1]}`;
}

function formatAf(af: number): string {
  const pct = af * 100;
  if (pct === 0) return "0%";
  if (pct < 0.01) return `${pct.toPrecision(2)}%`;
  return `${pct.toFixed(2)}%`;
}

function AllVariantsTable({
  report,
  review,
  tierFilter,
  onTierFilter,
}: {
  report: DraftReport;
  review: ReviewStatusResponse;
  tierFilter: AcmgTier | null;
  onTierFilter: (t: AcmgTier | null) => void;
}) {
  const [variants, setVariants] = useState<ClassifiedVariant[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.getVariants().then(setVariants).catch((err) => setError(err.message));
  }, []);

  if (error) return <ErrorPanel message={error} />;
  if (!variants) return <div className="py-6 text-on-surface-variant font-ui text-ui-body-md">Loading all {report.totalVariantsReviewed} variants…</div>;

  const drafted = new Set(report.drafts.map((d) => `${d.chrom}:${d.pos}`));
  const tierCounts: Partial<Record<AcmgTier, number>> = {};
  for (const v of variants) tierCounts[v.classification.tier] = (tierCounts[v.classification.tier] ?? 0) + 1;
  const shown = (tierFilter ? variants.filter((v) => v.classification.tier === tierFilter) : variants)
    .slice()
    .sort((a, b) => a.pos - b.pos);

  const chip = (label: string, count: number, active: boolean, onClick: () => void) => (
    <button
      key={label}
      onClick={onClick}
      aria-pressed={active}
      className={`px-3 py-1 font-ui text-caption uppercase tracking-wider border transition-colors ${
        active
          ? "bg-primary text-on-primary border-primary"
          : "bg-surface-container-lowest text-on-surface-variant border-hairline hover:border-outline hover:text-primary"
      }`}
    >
      {label} <span className="opacity-70">{count}</span>
    </button>
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-ui text-caption uppercase tracking-wider text-on-surface-variant mr-1">Filter by tier</span>
        {chip("All", variants.length, tierFilter === null, () => onTierFilter(null))}
        {TIER_ORDER.filter((t) => tierCounts[t]).map((t) =>
          chip(t, tierCounts[t]!, tierFilter === t, () => onTierFilter(tierFilter === t ? null : t)),
        )}
      </div>

      <p className="font-ui text-caption text-on-surface-variant">
        Tiers come from the simplified ACMG-inspired scorer (not clinical-grade) unless ClinVar has a confirmed
        classification. Population frequency is from dbSNP (gnomAD / TOPMed / ALFA / 1000 Genomes); "—" means no
        frequency could be attributed to this exact allele.
      </p>

      <div className="w-full bg-surface-container-lowest shadow-sm overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="bg-primary text-on-primary font-ui text-ui-label-bold uppercase tracking-wider">
              <th className="py-2.5 px-3">Gene</th>
              <th className="py-2.5 px-3">Variant</th>
              <th className="py-2.5 px-3">Consequence</th>
              <th className="py-2.5 px-3 text-right">Population AF</th>
              <th className="py-2.5 px-3 text-center">ACMG (simplified/ClinVar)</th>
              <th className="py-2.5 px-3 text-right">Review</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline-soft font-ui text-ui-body-md">
            {shown.map((v) => {
              const key = `${v.chrom}:${v.pos}`;
              const isDrafted = drafted.has(key);
              const decision = review.state.decisions[key];
              const evidence =
                v.classification.source === "simplified-scorer"
                  ? v.classification.evidence.map((e) => `${e.code}: ${e.description}`).join("\n")
                  : `ClinVar: ${v.classification.clinvarRecord.clinicalSignificance}`;
              return (
                <tr key={`${key}:${v.alleleString}`} className="hover:bg-surface-container-low transition-colors">
                  <td className="py-2 px-3 align-top font-ui-label-bold text-primary font-semibold whitespace-nowrap">{v.gene ?? "—"}</td>
                  <td className="py-2 px-3 align-top">
                    <div className="font-genomic text-code-genomic text-primary">{v.hgvsc ?? key}</div>
                    <div className="font-genomic text-code-genomic-sm text-on-surface-variant">
                      {[v.hgvsp, v.rsIds[0] ?? (v.hgvsc ? key : null)].filter(Boolean).join(" · ")}
                    </div>
                  </td>
                  <td className="py-2 px-3 align-top text-on-surface-variant">{v.consequence}</td>
                  <td className="py-2 px-3 align-top text-right whitespace-nowrap">
                    {v.populationAf === null ? (
                      <span className="text-outline">—</span>
                    ) : (
                      <>
                        <div className="font-genomic text-code-genomic text-primary">{formatAf(v.populationAf)}</div>
                        <div className="font-ui text-caption text-on-surface-variant">{describeAfSource(v.populationAfSource)}</div>
                      </>
                    )}
                  </td>
                  <td className="py-2 px-3 align-top text-center" title={evidence || "No scoring evidence"}>
                    <AcmgChip tier={v.classification.tier} />
                  </td>
                  <td className="py-2 px-3 align-top text-right whitespace-nowrap">
                    {isDrafted ? (
                      <div className="inline-flex items-center gap-3">
                        <DecisionBadge decision={decision?.decision ?? null} />
                        <ReviewLink variantKey={key} />
                      </div>
                    ) : (
                      <span className="font-ui text-caption uppercase tracking-wider text-outline">Not drafted</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const TIER_ORDER: AcmgTier[] = ["Pathogenic", "Likely Pathogenic", "VUS", "Likely Benign", "Benign"];

function formatTierBreakdown(byTier: Record<string, number> | undefined): string | undefined {
  if (!byTier) return undefined;
  return TIER_ORDER.filter((t) => byTier[t])
    .map((t) => `${byTier[t]} ${t}`)
    .join(" · ");
}

function SummaryStat({
  label,
  value,
  detail,
  tone = "default",
}: {
  label: string;
  value: string | number;
  detail?: string;
  tone?: "default" | "muted" | "approved" | "pending";
}) {
  const toneClass = {
    default: "text-primary",
    muted: "text-on-surface-variant",
    approved: "text-approved",
    pending: "text-pending",
  }[tone];
  return (
    <div className="bg-surface-container-lowest shadow-sm px-4 py-3 flex flex-col gap-0.5">
      <span className="font-ui text-caption uppercase tracking-wider text-on-surface-variant">{label}</span>
      <span className={`font-headline text-headline-sm ${toneClass}`}>{value}</span>
      {detail && <span className="font-ui text-caption text-on-surface-variant">{detail}</span>}
    </div>
  );
}

export function LoadingPanel() {
  return <div className="w-full max-w-[1400px] mx-auto px-8 py-10 text-on-surface-variant">Loading real data…</div>;
}

export function ErrorPanel({ message }: { message: string }) {
  return (
    <div className="w-full max-w-[1400px] mx-auto px-8 py-10">
      <div className="bg-error-container text-on-error-container p-4 border-l-4 border-error">
        <div className="font-ui text-ui-label-bold uppercase">Could not load data</div>
        <div className="font-ui text-ui-body-md mt-1">{message}</div>
      </div>
    </div>
  );
}
