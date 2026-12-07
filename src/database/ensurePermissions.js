import { prisma } from '../config/db.js';

/**
 * Admin permissions added after the first seed. Upserting them is safe to run
 * any number of times, in any environment: it only adds what is missing and
 * grants it to SUPER_ADMIN. It never touches admin accounts or passwords.
 *
 * Runs on server startup, and on demand with `npm run prisma:seed-permissions`.
 */
export const REQUIRED_PERMISSIONS = [
  { name: 'rewards.view', description: 'Monitor driver streaks, scratch cards, wallets and payouts' },
  { name: 'rewards.manage', description: 'Process Wala Wallet payouts and adjust coin balances' },
];

export const ensureAdminPermissions = async (client = prisma) => {
  const superAdmin = await client.adminRole.findUnique({ where: { name: 'SUPER_ADMIN' } });
  const added = [];

  for (const perm of REQUIRED_PERMISSIONS) {
    const existing = await client.adminPermission.findUnique({ where: { name: perm.name } });
    const row = existing ?? (await client.adminPermission.create({ data: perm }));
    if (!existing) added.push(perm.name);

    if (superAdmin) {
      await client.adminRolePermission.upsert({
        where: { roleId_permissionId: { roleId: superAdmin.id, permissionId: row.id } },
        update: {},
        create: { roleId: superAdmin.id, permissionId: row.id },
      });
    }
  }
  return { added, superAdminLinked: Boolean(superAdmin) };
};

// `node src/database/ensurePermissions.js`
if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('src/database/ensurePermissions.js')) {
  ensureAdminPermissions()
    .then(({ added, superAdminLinked }) => {
      console.log(
        added.length ? `✅ Added permissions: ${added.join(', ')}` : '✅ All admin permissions already present',
      );
      if (!superAdminLinked) console.warn('⚠️ SUPER_ADMIN role not found: run the full seed first.');
    })
    .catch((e) => {
      console.error('❌ Could not ensure admin permissions:', e.message);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
