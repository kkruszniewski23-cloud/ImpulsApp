/**
 * cleanup.js
 * Standalone one-off Node.js script to bulk delete specific documents from Firestore.
 * 
 * Instructions:
 * 1. Place your Firebase service account key in the same directory and rename it to 'serviceAccountKey.json'.
 * 2. Run 'npm install firebase-admin'
 * 3. Run 'node cleanup.js'
 */

const admin = require('firebase-admin');
const path = require('path');

// Path to your local service account key file
const SERVICE_ACCOUNT_PATH = path.join(__dirname, 'serviceAccountKey.json');

try {
  // Initialize Firebase Admin SDK
  const serviceAccount = require(SERVICE_ACCOUNT_PATH);
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
  });
  console.log('✔ Firebase Admin SDK initialized successfully.');
} catch (error) {
  console.error('❌ Failed to initialize Firebase Admin. Make sure "serviceAccountKey.json" is in the same folder.');
  console.error(error.message);
  process.exit(1);
}

const db = admin.firestore();

/**
 * Bulk deletes documents from a collection that match a specific filter condition.
 * Firestore batches are limited to 500 write operations per batch.
 */
async function cleanupCollection() {
  // CONFIGURATION: Change collection and condition as needed
  const COLLECTION_NAME = 'reflections'; // Target collection (reflections, friend_requests, notifications_logs, users, etc.)
  
  console.log(`\n🔍 Scanning collection "${COLLECTION_NAME}"...`);

  try {
    const collectionRef = db.collection(COLLECTION_NAME);
    const snapshot = await collectionRef.get();

    if (snapshot.empty) {
      console.log(`ℹ No documents found in "${COLLECTION_NAME}".`);
      return;
    }

    const docsToDelete = [];

    snapshot.forEach(doc => {
      const data = doc.data();

      // --- DEFINE FILTER CONDITIONS HERE ---
      const isInvalidAuthor = (data.authorId === undefined || data.authorId === null || data.authorId === '');
      const isInvalidXP = (typeof data.xp === 'number' && data.xp < 0);
      const isMissingRequiredFields = !data.createdAt;

      // Match documents based on conditions (e.g. authorId is missing OR xp is negative)
      if (isInvalidAuthor || isInvalidXP || isMissingRequiredFields) {
        docsToDelete.push(doc.ref);
      }
    });

    const totalToDeleted = docsToDelete.length;
    console.log(`📈 Found ${snapshot.size} total documents. ${totalToDeleted} matched the cleanup criteria.`);

    if (totalToDeleted === 0) {
      console.log('✨ No matching documents require deletion.');
      return;
    }

    // Delete in batches of 500 (Firestore transaction/batch limit)
    const BATCH_SIZE = 500;
    let batch = db.batch();
    let count = 0;

    for (let i = 0; i < totalToDeleted; i++) {
      batch.delete(docsToDelete[i]);
      count++;

      // When reaching batch limit, commit and start a new batch
      if (count === BATCH_SIZE) {
        await batch.commit();
        console.log(`♻ Committed batch of ${count} deletions.`);
        batch = db.batch();
        count = 0;
      }
    }

    // Commit any remaining deletions
    if (count > 0) {
      await batch.commit();
      console.log(`♻ Committed final batch of ${count} deletions.`);
    }

    console.log(`\n🎉 Success! Successfully deleted ${totalToDeleted} matching documents from "${COLLECTION_NAME}".`);

  } catch (error) {
    console.error('❌ An error occurred during the cleanup process:', error);
  }
}

// Run the script
cleanupCollection();
