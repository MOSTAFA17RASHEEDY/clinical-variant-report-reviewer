import fs from "node:fs";
import path from "node:path";
import { config } from "../lib/config.js";
import {
  parseVepJsonLines,
  annotateVariant,
  resolvePopulationAf,
  type AnnotatedVariant,
  type FrequencyData,
} from "../lib/annotate-pipeline.js";
import { dbsnpSummariesByRsId, refsnpAlleleObservations } from "../lib/ncbi.js";

const VEP_OUTPUT = path.join(config.projectRoot, "data/annotated/NA12878.vep.json");
const OUTPUT = path.join(config.projectRoot, "data/annotated/variants.json");

async function main() {
  if (!fs.existsSync(VEP_OUTPUT)) {
    console.error(`VEP output not found at ${VEP_OUTPUT}.`);
    console.error("Run vep/run-vep.sh first (see vep/README.md for the offline-cache vs --database choice).");
    process.exit(1);
  }

  const variants = parseVepJsonLines(fs.readFileSync(VEP_OUTPUT, "utf-8"));
  console.log(`Loaded ${variants.length} VEP-annotated variants.`);

  const allRsIds = variants.flatMap((v) => (v.colocated_variants ?? []).map((cv) => cv.id).filter((id) => id.startsWith("rs")));
  console.log(`Fetching dbSNP population frequencies for ${new Set(allRsIds).size} rsIDs...`);
  const freqData: FrequencyData = { summaries: await dbsnpSummariesByRsId(allRsIds), refsnp: new Map() };
  console.log(`  got ${freqData.summaries.size} dbSNP summaries.`);

  // esummary lists one allele per study, which can't be attributed at
  // multi-allelic sites — fetch exact per-allele counts only for those.
  const unresolved = variants.filter((v) => {
    const rsIds = (v.colocated_variants ?? []).map((cv) => cv.id).filter((id) => id.startsWith("rs"));
    return rsIds.length > 0 && resolvePopulationAf(v, rsIds, freqData).populationAf === null;
  });
  const fallbackIds = [...new Set(unresolved.flatMap((v) => (v.colocated_variants ?? []).map((cv) => cv.id).filter((id) => id.startsWith("rs"))))];
  console.log(`Fetching per-allele counts from NCBI Variation Services for ${fallbackIds.length} ambiguous rsIDs (~1/sec)...`);
  for (const [i, rsId] of fallbackIds.entries()) {
    freqData.refsnp.set(rsId, await refsnpAlleleObservations(rsId));
    if ((i + 1) % 50 === 0) console.log(`  ${i + 1}/${fallbackIds.length}`);
  }
  console.log("Cross-referencing ClinVar...");

  const annotated: AnnotatedVariant[] = [];
  for (const [i, v] of variants.entries()) {
    const result = await annotateVariant(v, freqData);
    annotated.push(result);
    if ((i + 1) % 25 === 0 || i === variants.length - 1) {
      console.log(`  ${i + 1}/${variants.length}`);
    }
  }

  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  fs.writeFileSync(OUTPUT, JSON.stringify(annotated, null, 2));

  const withRsidHit = annotated.filter((a) => a.clinvar.source === "rsid").length;
  const withCoordHit = annotated.filter((a) => a.clinvar.source === "coordinate").length;
  const unclassified = annotated.filter((a) => a.clinvar.source === "none").length;
  console.log(`\nDone. Wrote ${OUTPUT}`);
  console.log(`  ClinVar match via rsID:       ${withRsidHit}`);
  console.log(`  ClinVar match via coordinate: ${withCoordHit}`);
  console.log(`  No ClinVar classification:    ${unclassified} (candidates for Phase 2 scoring)`);
  const withAf = annotated.filter((a) => a.populationAf !== null).length;
  const withRs = annotated.filter((a) => a.rsIds.length > 0).length;
  console.log(`  Population frequency found:   ${withAf} (of ${withRs} with an rsID; the rest are ambiguous alleles or absent from large cohorts)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
