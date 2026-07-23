import { createClient } from 'npm:@base44/sdk@0.8.31';

// Target the Rowing Hub app specifically
const base44 = createClient({ appId: '6a619d9cf9413cd0d442de27' });

async function main() {
  const data_file = Deno.args[0] || '/tmp/rowing_hub_records.json';
  
  const fileContent = await Deno.readTextFile(data_file);
  const allRecords = JSON.parse(fileContent) as Record<string, unknown>[];
  console.log(`Loaded ${allRecords.length} records from ${data_file}`);

  const batchSize = 50;
  let totalInserted = 0;
  let totalErrors = 0;
  const totalBatches = Math.ceil(allRecords.length / batchSize);

  for (let i = 0; i < allRecords.length; i += batchSize) {
    const batch = allRecords.slice(i, i + batchSize);
    const batchNum = Math.floor(i / batchSize) + 1;

    try {
      for (const rec of batch) {
        await (base44 as any).asServiceRole.entities.SessionLog.create(rec);
        totalInserted++;
      }
      console.log(`Batch ${batchNum}/${totalBatches} ✓ (${totalInserted} inserted so far)`);
    } catch (err: any) {
      console.error(`Batch ${batchNum} error: ${err.message}`);
      totalErrors += batch.length;
    }
  }

  console.log(`\nDone. Inserted: ${totalInserted}, Errors: ${totalErrors}`);
}

main().catch(console.error);
