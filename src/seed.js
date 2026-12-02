import { seedDatabase, countRows } from './db.js';

const reset = process.argv.includes('--reset');
if (reset) {
  seedDatabase({ reset: true });
  console.log('Database di-reset dan di-seed ulang.');
} else if (countRows('users') === 0) {
  seedDatabase();
  console.log('Database di-seed.');
} else {
  console.log('Database sudah berisi data. Gunakan "npm run reset" untuk seed ulang (data akan dihapus).');
}
