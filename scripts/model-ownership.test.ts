import { describe, expect, it } from 'vitest';
import { checkModelOwnership } from './model-ownership.js';

const prisma = [
  {
    path: 'src/platform/schema.prisma',
    content: 'generator client {\n  provider = "prisma-client"\n}\n',
  },
  {
    path: 'src/modules/scheduling/scheduling.prisma',
    content: `model Appointment {
  id        String @id
  patientId String
  @@map("appointment")
}`,
  },
  {
    path: 'src/modules/payments/payments.prisma',
    content: `model Payment {
  id            String @id
  appointmentId String // plain ID, fine
  @@map("payment")
}`,
  },
];

describe('checkModelOwnership', () => {
  it('passes when repos only touch their own models', () => {
    const repos = [
      {
        path: 'src/modules/scheduling/scheduling.repo.ts',
        content: `await db().appointment.findMany({ where: {} });
await db().$queryRaw\`SELECT * FROM "appointment" WHERE id = \${id} FOR UPDATE\`;`,
      },
    ];
    expect(checkModelOwnership(prisma, repos)).toEqual([]);
  });

  it("flags a repo using another module's model", () => {
    const repos = [
      {
        path: 'src/modules/scheduling/scheduling.repo.ts',
        content: `await db().payment.update({ where: { id }, data: {} });`,
      },
    ];
    const v = checkModelOwnership(prisma, repos);
    expect(v).toHaveLength(1);
    expect(v[0]!.rule).toBe('foreign-model-access');
    expect(v[0]!.message).toContain('payments');
  });

  it("flags raw SQL referencing another module's table", () => {
    const repos = [
      {
        path: 'src/modules/scheduling/scheduling.repo.ts',
        content: 'await db().$executeRaw`UPDATE payment SET status = ${s}`;',
      },
    ];
    expect(checkModelOwnership(prisma, repos).map((x) => x.rule)).toEqual(['foreign-table-sql']);
  });

  it('flags a Prisma relation across modules', () => {
    const withRelation = [
      ...prisma.slice(0, 2),
      {
        path: 'src/modules/payments/payments.prisma',
        content: `model Payment {
  id          String      @id
  appointment Appointment @relation(fields: [appointmentId], references: [id])
  appointmentId String
}`,
      },
    ];
    const v = checkModelOwnership(withRelation, []);
    expect(v.map((x) => x.rule)).toEqual(['cross-module-relation']);
  });

  it('flags a model declared outside a module', () => {
    const v = checkModelOwnership(
      [{ path: 'src/platform/schema.prisma', content: 'model Stray {\n  id String @id\n}\n' }],
      [],
    );
    expect(v.map((x) => x.rule)).toEqual(['model-outside-module']);
  });

  it('ignores commented-out code in schemas', () => {
    const v = checkModelOwnership(
      [
        ...prisma,
        {
          path: 'src/modules/audit/audit.prisma',
          content: 'model AuditLog {\n  id String @id\n  // appointment Appointment\n}\n',
        },
      ],
      [],
    );
    expect(v).toEqual([]);
  });
});
