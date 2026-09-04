/**
 * cleanup.js
 * Standalone one-off Node.js script to bulk delete specific documents from
 * Firestore. Uses the Admin SDK, which bypasses firestore.rules entirely --
 * treat it with the same care as direct database access.
 *
 * Setup:
 * 1. Get a service account key (Firebase Console -> Project Settings ->
 *    Service Accounts -> Generate new private key) and save it OUTSIDE this
 *    repository -- e.g. in your home directory, never inside the project
 *    folder. It grants full read/write on Firestore/Storage/Auth with no
 *    rules check, so it must never end up in git history.
 * 2. Run 'npm install firebase-admin' (if not already available).
 * 3. Run: node cleanup.cjs --key /path/to/your-key.json --collection <name>
 *
 * Safety model (audit D18):
 * - Defaults to a DRY RUN: it reports what it would delete and changes
 *   nothing. Nothing is ever deleted without --confirm.
 * - --confirm still stops for an interactive y/n prompt showing the exact
 *   collection, filter, and document count before writing anything.
 * - --collection is required -- there is no default collection, so this
 *   can't be run against the wrong data by mistake.
 * - The collection is scanned in pages (not one unbounded .get()), so it
 *   doesn't have to hold the entire collection in memory at once.
 */

const admin = require('firebase-admin');
const path = require('path');
const readline = require('readline');

function parseArgs(argv) {
  const args = { confirm: false, pageSize: 500 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--key') args.keyPath = argv[++i];
    else if (arg === '--collection') args.collection = argv[++i];
    else if (arg === '--confirm') args.confirm = true;
    else if (arg === '--page-size') args.pageSize = parseInt(argv[++i], 10) || 500;
  }
  return args;
}

function askYesNo(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim().toLowerCase() === 'y' || answer.trim().toLowerCase() === 'yes');
    });
  });
}

// --- DEFINE FILTER CONDITIONS HERE ---
// Matches the original script's intent: documents that look incomplete or
// corrupt (missing authorId, negative xp, or missing createdAt).
function matchesCleanupCriteria(data) {
  const isInvalidAuthor = data.authorId === undefined || data.authorId === null || data.authorId === '';
  const isInvalidXP = typeof data.xp === 'number' && data.xp < 0;
  const isMissingRequiredFields = !data.createdAt;
  return isInvalidAuthor || isInvalidXP || isMissingRequiredFields;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (!args.collection) {
    console.error('❌ Missing required --collection <name>.');
    console.error('   Usage: node cleanup.cjs --key /path/to/key.json --collection reflections [--confirm]');
    process.exit(1);
  }
  if (!args.keyPath) {
    console.error('❌ Missing required --key /path/to/serviceAccountKey.json.');
    console.error('   Point this at a key file OUTSIDE the repository -- never place one in this folder.');
    process.exit(1);
  }

  const resolvedKeyPath = path.resolve(args.keyPath);
  try {
    const serviceAccount = require(resolvedKeyPath);
    admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
    console.log('✔ Firebase Admin SDK initialized successfully.');
  } catch (error) {
    console.error(`❌ Failed to initialize Firebase Admin using key at "${resolvedKeyPath}".`);
    console.error(error.message);
    process.exit(1);
  }

  const db = admin.firestore();

  console.log(`\n🔍 Scanning collection "${args.collection}" (${args.confirm ? 'LIVE -- will delete matches' : 'DRY RUN -- nothing will be deleted'})...`);

  const docsToDelete = [];
  let totalScanned = 0;
  let lastDoc = null;

  // Page through the collection instead of one unbounded .get(), so a large
  // collection doesn't have to be held in memory all at once (audit D18).
  for (;;) {
    let query = db.collection(args.collection).orderBy(admin.firestore.FieldPath.documentId()).limit(args.pageSize);
    if (lastDoc) query = query.startAfter(lastDoc);
    const snapshot = await query.get();
    if (snapshot.empty) break;

    snapshot.forEach((doc) => {
      totalScanned++;
      if (matchesCleanupCriteria(doc.data())) {
        docsToDelete.push(doc.ref);
      }
    });

    lastDoc = snapshot.docs[snapshot.docs.length - 1];
    if (snapshot.size < args.pageSize) break;
  }

  console.log(`📈 Scanned ${totalScanned} documents. ${docsToDelete.length} matched the cleanup criteria.`);

  if (docsToDelete.length === 0) {
    console.log('✨ No matching documents require deletion.');
    return;
  }

  console.log('   Sample matching document IDs:', docsToDelete.slice(0, 10).map((ref) => ref.id).join(', '));

  if (!args.confirm) {
    console.log('\nℹ Dry run complete. Re-run with --confirm to actually delete these documents.');
    return;
  }

  const proceed = await askYesNo(
    `\n⚠ About to PERMANENTLY delete ${docsToDelete.length} document(s) from "${args.collection}". Type "y" to proceed: `
  );
  if (!proceed) {
    console.log('Aborted -- nothing was deleted.');
    return;
  }

  const BATCH_SIZE = 500;
  let batch = db.batch();
  let count = 0;

  for (let i = 0; i < docsToDelete.length; i++) {
    batch.delete(docsToDelete[i]);
    count++;

    if (count === BATCH_SIZE) {
      await batch.commit();
      console.log(`♻ Committed batch of ${count} deletions.`);
      batch = db.batch();
      count = 0;
    }
  }

  if (count > 0) {
    await batch.commit();
    console.log(`♻ Committed final batch of ${count} deletions.`);
  }

  console.log(`\n🎉 Success! Deleted ${docsToDelete.length} matching documents from "${args.collection}".`);
}

main().catch((error) => {
  console.error('❌ An error occurred during the cleanup process:', error);
  process.exit(1);
});
