import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

// Classroom Navigator's school key (issue 1090). Payload lets any login own a document lock or a
// preference row, so its two link tables gain a column for the new login; nothing writes it.
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE "classroom_keys" (
      "id" serial PRIMARY KEY NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "enable_a_p_i_key" boolean,
      "api_key" varchar,
      "api_key_index" varchar
    );
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "classroom_keys_id" integer;
    ALTER TABLE "payload_preferences_rels" ADD COLUMN "classroom_keys_id" integer;
    CREATE INDEX "classroom_keys_updated_at_idx" ON "classroom_keys" USING btree ("updated_at");
    CREATE INDEX "classroom_keys_created_at_idx" ON "classroom_keys" USING btree ("created_at");
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_classroom_keys_fk" FOREIGN KEY ("classroom_keys_id") REFERENCES "public"."classroom_keys"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "payload_preferences_rels" ADD CONSTRAINT "payload_preferences_rels_classroom_keys_fk" FOREIGN KEY ("classroom_keys_id") REFERENCES "public"."classroom_keys"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_classroom_keys_id_idx" ON "payload_locked_documents_rels" USING btree ("classroom_keys_id");
    CREATE INDEX "payload_preferences_rels_classroom_keys_id_idx" ON "payload_preferences_rels" USING btree ("classroom_keys_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "classroom_keys_id";
    ALTER TABLE "payload_preferences_rels" DROP COLUMN "classroom_keys_id";
    DROP TABLE "classroom_keys";
  `)
}
