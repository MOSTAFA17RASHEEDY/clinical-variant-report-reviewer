import { clinvarLookupByRsId, clinvarLookupByCoordinate, type ClinVarRecord } from "./ncbi.js";
import type { VepVariant, VepTranscriptConsequence } from "./vep-types.js";
import {
  frequencyForVariant,
  frequencyFromRefsnp,
  type DbsnpSummary,
  type RefsnpAlleleObservation,
} from "./population-frequency.js";

/** Pre-fetched frequency data for a whole run, keyed by rsID. */
export type FrequencyData = {
  summaries: Map<string, DbsnpSummary>;
  refsnp: Map<string, RefsnpAlleleObservation[]>; // only fetched where summaries were ambiguous
};

export type AnnotatedVariant = {
  chrom: string;
  pos: number;
  alleleString: string;
  rsIds: string[];
  gene: string | null;
  consequence: string;
  consequenceTerms: string[];
  impact: string | null;
  hgvsc: string | null;
  hgvsp: string | null;
  siftPrediction: string | null;
  polyphenPrediction: string | null;
  populationAf: number | null;
  // Where populationAf came from, e.g. "dbSNP rs13042390 (GnomAD_genomes)" or
  // "VEP --af" — null when no frequency could be attributed to this allele.
  populationAfSource: string | null;
  clinvar: {
    source: "rsid" | "coordinate" | "none";
    exactMatch: boolean;
    records: ClinVarRecord[];
  };
};

export function pickTranscriptConsequence(v: VepVariant): VepTranscriptConsequence | undefined {
  const tcs = v.transcript_consequences ?? [];
  return tcs.find((tc) => tc.canonical === 1) ?? tcs[0];
}

export function parseVepJsonLines(raw: string): VepVariant[] {
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as VepVariant);
}

// --af's 1000-Genomes frequency data is stored per-allele, per-population
// (e.g. {"T": {"af": 0.23, "eas_af": 0.1, ...}}) — take the highest value
// found anywhere as a conservative "at least this common" signal, since the
// scorer only needs "is this plausibly common" rather than a specific
// population breakdown.
function extractMaxPopulationAf(v: VepVariant): number | null {
  let max: number | null = null;
  for (const cv of v.colocated_variants ?? []) {
    if (!cv.frequencies) continue;
    for (const alleleFreqs of Object.values(cv.frequencies)) {
      for (const val of Object.values(alleleFreqs)) {
        if (typeof val === "number" && (max === null || val > max)) max = val;
      }
    }
  }
  return max;
}

/**
 * VEP's own --af data wins when present (offline-cache runs); otherwise the
 * first colocated rsID whose dbSNP record yields an unambiguous frequency for
 * this exact allele is used. See population-frequency.ts for the matching
 * rules and why ambiguous cases are left as null.
 */
export function resolvePopulationAf(
  v: VepVariant,
  rsIds: string[],
  freqData: FrequencyData | undefined,
): { populationAf: number | null; populationAfSource: string | null } {
  const vepAf = extractMaxPopulationAf(v);
  if (vepAf !== null) return { populationAf: vepAf, populationAfSource: "VEP --af" };
  for (const rsId of rsIds) {
    const summary = freqData?.summaries.get(rsId);
    const fromSummary = summary ? frequencyForVariant(summary, v.allele_string) : null;
    const freq = fromSummary ?? (freqData?.refsnp.has(rsId)
      ? frequencyFromRefsnp(rsId, freqData.refsnp.get(rsId)!, v.allele_string)
      : null);
    if (freq) return { populationAf: freq.af, populationAfSource: `dbSNP ${freq.rsId} (${freq.study})` };
  }
  return { populationAf: null, populationAfSource: null };
}

export async function annotateVariant(
  v: VepVariant,
  freqData?: FrequencyData,
): Promise<AnnotatedVariant> {
  const tc = pickTranscriptConsequence(v);
  const gene = tc?.gene_symbol ?? null;
  const hgvsc = tc?.hgvsc ?? null;
  const rsIds = (v.colocated_variants ?? [])
    .map((cv) => cv.id)
    .filter((id) => id.startsWith("rs"));

  const base = {
    chrom: v.seq_region_name,
    pos: v.start,
    alleleString: v.allele_string,
    rsIds,
    gene,
    consequence: v.most_severe_consequence,
    consequenceTerms: tc?.consequence_terms ?? [v.most_severe_consequence],
    impact: tc?.impact ?? null,
    hgvsc,
    hgvsp: tc?.hgvsp ?? null,
    siftPrediction: tc?.sift_prediction ?? null,
    polyphenPrediction: tc?.polyphen_prediction ?? null,
    ...resolvePopulationAf(v, rsIds, freqData),
  };

  if (rsIds.length > 0) {
    const records = await clinvarLookupByRsId(rsIds[0]);
    if (records.length > 0) {
      return { ...base, clinvar: { source: "rsid", exactMatch: true, records } };
    }
  }

  if (gene && hgvsc) {
    const { records, exactMatch } = await clinvarLookupByCoordinate(v.seq_region_name, v.start, hgvsc, gene);
    if (records.length > 0) {
      return { ...base, clinvar: { source: "coordinate", exactMatch, records } };
    }
  }

  return { ...base, clinvar: { source: "none", exactMatch: false, records: [] } };
}
