// Offline tests for dbSNP allele-frequency attribution, using real esummary
// values captured for variants in this sample (chr20, NA12878).
import assert from "node:assert/strict";
import { frequencyForVariant, frequencyFromRefsnp, parseGlobalMafs, type DbsnpSummary } from "../lib/population-frequency.js";

function summary(rsId: string, spdi: string, mafs: [string, string][]): DbsnpSummary {
  return { rsId, spdi: spdi.split(","), globalMafs: parseGlobalMafs(mafs.map(([study, freq]) => ({ study, freq }))) };
}

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

check("biallelic SNV, alt reported -> gnomAD value used", () => {
  const s = summary("rs13042390", "NC_000020.11:10000774:A:G", [
    ["GENOME_DK", "G=0.1/4"],
    ["GnomAD_genomes", "G=0.254324/37881"],
    ["TOPMED", "G=0.244116/64615"],
  ]);
  assert.deepEqual(frequencyForVariant(s, "A/G"), { af: 0.254324, study: "GnomAD_genomes", rsId: "rs13042390" });
});

check("small studies are ignored (GENOME_DK only -> null)", () => {
  const s = summary("rs1", "NC_000020.11:10:A:G", [["GENOME_DK", "G=0.1/4"]]);
  assert.equal(frequencyForVariant(s, "A/G"), null);
});

check("biallelic SNV, REF reported -> complement", () => {
  const s = summary("rs2", "NC_000020.11:10:C:T", [["GnomAD_genomes", "C=0.2/100"]]);
  assert.equal(frequencyForVariant(s, "C/T")?.af, 0.8);
});

check("multi-allelic SNV, REF reported -> null (can't split across alts)", () => {
  const s = summary("rs6057071", "NC_000020.11:10002076:G:A,NC_000020.11:10002076:G:C", [
    ["GnomAD_genomes", "G=0.046775/6980"],
    ["TOPMED", "G=0.046337/12265"],
  ]);
  assert.equal(frequencyForVariant(s, "G/A"), null);
});

check("multi-allelic SNV, our alt reported -> used", () => {
  const s = summary("rs652633", "NC_000020.11:10049539:T:A,NC_000020.11:10049539:T:G", [
    ["GnomAD_genomes", "A=0.2478755/36927"],
  ]);
  assert.equal(frequencyForVariant(s, "T/A")?.af, 0.2478755);
  assert.equal(frequencyForVariant(s, "T/G"), null, "the other alt must not inherit A's frequency");
});

check("simple deletion, '-' notation", () => {
  const s = summary("rs148718039", "NC_000020.11:10011399:G:", [["GnomAD_genomes", "-=0.165245/24641"]]);
  assert.equal(frequencyForVariant(s, "G/-")?.af, 0.165245);
});

check("repeat deletion: VEP left-trimmed vs dbSNP expanded SPDI", () => {
  const s = summary("rs33958670", "NC_000020.11:10009685:TAT:T,NC_000020.11:10009685:TAT:TATAT", [
    ["GnomAD_genomes", "-=0.367253/54670"],
  ]);
  assert.equal(frequencyForVariant(s, "TA/-")?.af, 0.367253);
  assert.equal(frequencyForVariant(s, "-/TA"), null, "insertion allele must not get the deletion's frequency");
});

check("multi-length repeat with ambiguous '-' -> null", () => {
  const s = summary(
    "rs199805976",
    "NC_000020.11:1:AAATAAATAAAT:AAATAAAT,NC_000020.11:1:AAATAAATAAAT:AAAT",
    [["1000Genomes", "-=0.0116/58"]],
  );
  assert.equal(frequencyForVariant(s, "AAAT/-"), null);
});

check("allele not at this rsID -> null", () => {
  const s = summary("rs3", "NC_000020.11:10:A:G", [["GnomAD_genomes", "G=0.3/10"]]);
  assert.equal(frequencyForVariant(s, "A/T"), null);
});

check("zero-count entries are skipped, falls through to next study", () => {
  const s = summary("rs4", "NC_000020.11:10:A:G", [
    ["GnomAD_genomes", "G=0./0"],
    ["TOPMED", "G=0.07/500"],
  ]);
  assert.deepEqual(frequencyForVariant(s, "A/G"), { af: 0.07, study: "TOPMED", rsId: "rs4" });
});


// --- refsnp per-allele fallback ---

check("refsnp: multi-allelic SNV with minor REF resolves exact alt count (rs6039649)", () => {
  const obs = [
    { study: "GnomAD_genomes", del: "T", ins: "T", alleleCount: 39500, totalCount: 148914 },
    { study: "GnomAD_genomes", del: "T", ins: "C", alleleCount: 109414, totalCount: 148914 },
  ];
  assert.deepEqual(frequencyFromRefsnp("rs6039649", obs, "T/C"), { af: 0.734746, study: "GnomAD_genomes", rsId: "rs6039649" });
  assert.equal(frequencyFromRefsnp("rs6039649", obs, "T/A"), null, "alt A has no observation");
});

check("refsnp: repeat indel matched by net length in expanded form", () => {
  const obs = [
    { study: "GnomAD_genomes", del: "TGTGTGT", ins: "TGTGT", alleleCount: 300, totalCount: 1000 },
    { study: "GnomAD_genomes", del: "TGTGTGT", ins: "TGT", alleleCount: 10, totalCount: 1000 },
  ];
  assert.equal(frequencyFromRefsnp("rs33995818", obs, "TG/-")?.af, 0.3);
});
console.log(`\n${passed} population-frequency checks passed.`);
