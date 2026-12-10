/**
 * Population allele frequency from dbSNP's esummary `global_mafs`.
 *
 * Why this exists: VEP in --database mode returns no frequency data at all
 * (gnomAD is cache-only, and --af came back empty for every variant in the
 * real run — see vep/README.md). Without a frequency, the scorer's strongest
 * benign signal (BA1-like, >5% in the population) can never fire, so every
 * common SNP fell through to VUS. dbSNP already carries gnomAD / TOPMed /
 * ALFA / 1000 Genomes frequencies per rsID and is reachable through the same
 * NCBI E-utilities this project already uses — no 25 GB VEP cache needed.
 *
 * dbSNP's `global_mafs` is messier than it looks (found by inspecting real
 * responses for variants in this sample, not assumed):
 *  - Each study reports ONE allele and its frequency, and that allele is
 *    sometimes the REFERENCE (rs6057071 lists "G=0.048", meaning the alt is
 *    the ~95% major allele). Taking the number at face value would invert it.
 *  - Indel alleles are spelled inconsistently between studies: gnomAD/TOPMed
 *    use "-" for a deletion, ALFA spells out the full SPDI allele sequence.
 *  - Multi-allelic sites (repeat expansions, G/A/C SNVs) list one allele
 *    for the whole site, so a reference-allele frequency can't be split
 *    across the alts.
 *  - Small studies (GENOME_DK: 4 alleles) report frequencies like 0.1 that
 *    mean nothing.
 *
 * So: only large global cohorts are used, in a fixed priority order, and any
 * case where the reported allele can't be unambiguously tied to OUR alt
 * allele is skipped (returns null → "unknown") rather than guessed. A wrong
 * frequency is worse than a missing one for a tool that cites its evidence.
 */

export type DbsnpGlobalMaf = { study: string; allele: string; freq: number; alleleCount: number };

export type DbsnpSummary = {
  rsId: string; // "rs13042390"
  spdi: string[]; // ["NC_000020.11:10000774:A:G", ...] — one entry per alt allele
  globalMafs: DbsnpGlobalMaf[];
};

export type PopulationFrequency = {
  af: number; // frequency of this variant's ALT allele, 0-1
  study: string; // dbSNP study name it came from, e.g. "GnomAD_genomes"
  rsId: string;
};

// Large, global cohorts only, most authoritative first. The first study in
// this list that yields an unambiguous alt-allele frequency is used.
export const STUDY_PRIORITY = [
  "GnomAD_genomes",
  "GnomAD_exomes",
  "TOPMED",
  "ALFA",
  "1000Genomes_30X",
  "1000Genomes",
] as const;

export function parseGlobalMafs(raw: { study: string; freq: string }[] | undefined): DbsnpGlobalMaf[] {
  const out: DbsnpGlobalMaf[] = [];
  for (const m of raw ?? []) {
    // e.g. "G=0.254324/37881", "-=0.367253/54670", "C=0./0"
    const match = /^([^=]+)=([0-9.eE-]+)\/(\d+)$/.exec(m.freq ?? "");
    if (!match) continue;
    const freq = Number(match[2]);
    const alleleCount = Number(match[3]);
    if (!Number.isFinite(freq)) continue;
    out.push({ study: m.study, allele: match[1], freq, alleleCount });
  }
  return out;
}

type Change = { del: string; ins: string };

function trimCommon(c: Change): Change {
  let { del, ins } = c;
  while (del.length && ins.length && del[0] === ins[0]) {
    del = del.slice(1);
    ins = ins.slice(1);
  }
  while (del.length && ins.length && del[del.length - 1] === ins[ins.length - 1]) {
    del = del.slice(0, -1);
    ins = ins.slice(0, -1);
  }
  return { del, ins };
}

function parseSpdi(spdi: string): Change | null {
  // NC_000020.11:10002076:G:A  — the deleted or inserted part may be empty
  const parts = spdi.split(":");
  if (parts.length !== 4) return null;
  return { del: parts[2], ins: parts[3] };
}

/**
 * Whether a dbSNP SPDI allele describes the same change as our variant.
 * SNVs/MNVs must match exactly. Indels are compared by direction and net
 * length: dbSNP writes repeat-region indels fully expanded
 * (TAT→T) while VEP writes them left-trimmed (TA/-), so the bases differ
 * but within one rsID locus the same-length deletion is the same allele.
 */
function sameChange(ours: Change, theirs: Change): boolean {
  const a = trimCommon(ours);
  const b = trimCommon(theirs);
  const aIndel = a.del.length !== a.ins.length;
  const bIndel = b.del.length !== b.ins.length;
  if (!aIndel && !bIndel) return a.del === b.del && a.ins === b.ins;
  if (aIndel !== bIndel) return false;
  return a.ins.length - a.del.length === b.ins.length - b.del.length;
}

/**
 * Turns one study's reported allele into "ref", an alt index, or null when it
 * can't be pinned down.
 */
function resolveReportedAllele(allele: string, alts: Change[], refSeq: string): "ref" | number | null {
  if (allele === "-") {
    // gnomAD/TOPMed notation for "the deletion allele" — only usable when
    // the site has exactly one deletion alt.
    const deletions = alts
      .map((c, i) => ({ c: trimCommon(c), i }))
      .filter(({ c }) => c.del.length > c.ins.length);
    return deletions.length === 1 ? deletions[0].i : null;
  }
  const altHits = alts.map((c, i) => (c.ins === allele ? i : -1)).filter((i) => i >= 0);
  const isRef = allele === refSeq;
  if (isRef && altHits.length === 0) return "ref";
  if (!isRef && altHits.length === 1) return altHits[0];
  return null;
}

/**
 * @param alleleString VEP's allele_string for our variant, e.g. "A/G" or "TA/-"
 */
export function frequencyForVariant(summary: DbsnpSummary, alleleString: string): PopulationFrequency | null {
  const alleles = alleleString.split("/").map((a) => (a === "-" ? "" : a));
  if (alleles.length !== 2) return null; // multi-alt record — can't attribute one frequency
  const ours: Change = { del: alleles[0], ins: alleles[1] };

  const alts = summary.spdi.map(parseSpdi).filter((c): c is Change => c !== null);
  if (alts.length === 0) return null;
  const refSeq = alts[0].del;
  if (alts.some((c) => c.del !== refSeq)) return null; // inconsistent records

  const matching = alts.map((c, i) => (sameChange(ours, c) ? i : -1)).filter((i) => i >= 0);
  if (matching.length !== 1) return null; // our allele isn't (uniquely) this rsID's allele
  const ourAltIndex = matching[0];

  for (const study of STUDY_PRIORITY) {
    const entry = summary.globalMafs.find((m) => m.study === study);
    if (!entry || entry.alleleCount === 0) continue; // "0./0" = not observed / no data
    const resolved = resolveReportedAllele(entry.allele, alts, refSeq);
    if (resolved === ourAltIndex) {
      return { af: entry.freq, study, rsId: summary.rsId };
    }
    if (resolved === "ref" && alts.length === 1) {
      // Biallelic site where the study reported the reference allele:
      // alt frequency is the complement.
      return { af: Number((1 - entry.freq).toFixed(6)), study, rsId: summary.rsId };
    }
    // Otherwise ambiguous for this study — try the next one.
  }
  return null;
}

/**
 * One study's observed count for one allele, from NCBI Variation Services'
 * refsnp record (primary_snapshot_data.allele_annotations[].frequency[]).
 * Unlike esummary's global_mafs (one allele per study), this has an exact
 * count for EVERY allele — which is what resolves multi-allelic sites where
 * the reference is the minor allele (e.g. rs6039649: ref T 26.5%, alt C
 * 73.5%, alt A ~0), the single biggest group esummary couldn't attribute.
 */
export type RefsnpAlleleObservation = {
  study: string;
  del: string;
  ins: string;
  alleleCount: number;
  totalCount: number;
};

export function frequencyFromRefsnp(
  rsId: string,
  observations: RefsnpAlleleObservation[],
  alleleString: string,
): PopulationFrequency | null {
  const alleles = alleleString.split("/").map((a) => (a === "-" ? "" : a));
  if (alleles.length !== 2) return null;
  const ours: Change = { del: alleles[0], ins: alleles[1] };

  for (const study of STUDY_PRIORITY) {
    const rows = observations.filter((o) => o.study === study && o.totalCount > 0);
    if (rows.length === 0) continue;
    // Reference-allele rows have deleted === inserted; never match those.
    const hits = rows.filter((o) => o.del !== o.ins && sameChange(ours, { del: o.del, ins: o.ins }));
    if (hits.length !== 1) continue; // allele absent from this study, or ambiguous
    const h = hits[0];
    return { af: Number((h.alleleCount / h.totalCount).toFixed(6)), study, rsId };
  }
  return null;
}
