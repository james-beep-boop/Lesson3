import * as migration_20260608_024132_initial from './20260608_024132_initial'
import * as migration_20260608_145602_lesson_entities from './20260608_145602_lesson_entities'
import * as migration_20260608_224715_bundle_versioning from './20260608_224715_bundle_versioning'
import * as migration_20260609_164927_subjectgrade_unique_drop_media from './20260609_164927_subjectgrade_unique_drop_media'
import * as migration_20260609_170000_drop_subject_slug from './20260609_170000_drop_subject_slug'
import * as migration_20260622_210554_add_unit_fields from './20260622_210554_add_unit_fields'
import * as migration_20260623_151918_add_payload_jobs from './20260623_151918_add_payload_jobs'
import * as migration_20260624_221905_official_version_model from './20260624_221905_official_version_model'
import * as migration_20260625_125532_drop_lesson_bundles from './20260625_125532_drop_lesson_bundles'
import * as migration_20260628_154237_add_version_semver_unique from './20260628_154237_add_version_semver_unique'
import * as migration_20260629_213000_add_rate_limit_counters from './20260629_213000_add_rate_limit_counters'
import * as migration_20260702_015014_add_version_author from './20260702_015014_add_version_author'
import * as migration_20260702_194849_add_favorites from './20260702_194849_add_favorites'
import * as migration_20260702_230926_add_email_task from './20260702_230926_add_email_task'
import * as migration_20260703_041716_add_messaging from './20260703_041716_add_messaging'
import * as migration_20260706_175339_favorites_per_version from './20260706_175339_favorites_per_version'
import * as migration_20260710_041621_add_email_verification from './20260710_041621_add_email_verification'
import * as migration_20260719_185124_ares_resource_links_cutover from './20260719_185124_ares_resource_links_cutover'
import * as migration_20260719_210359_resource_links_child_rows from './20260719_210359_resource_links_child_rows'
import * as migration_20260721_025518_add_password_reset_email_task from './20260721_025518_add_password_reset_email_task'
import * as migration_20260806_185943_add_edit_recovery from './20260806_185943_add_edit_recovery'
import * as migration_20260812_180000_dedupe_pending_export_jobs from './20260812_180000_dedupe_pending_export_jobs'
import * as migration_20260814_235248_add_public_publication from './20260814_235248_add_public_publication'
import * as migration_20260817_141942_add_sign_in_disabled from './20260817_141942_add_sign_in_disabled'
import * as migration_20260820_223208_add_assignment_provenance from './20260820_223208_add_assignment_provenance'
import * as migration_20260821_234341_add_system_settings from './20260821_234341_add_system_settings'
import * as migration_20260822_011614_drop_outbound_email_flag from './20260822_011614_drop_outbound_email_flag'
import * as migration_20260919_222201_add_reset_password_requested_at from './20260919_222201_add_reset_password_requested_at'
import * as migration_20261009_082909_add_forum_enabled from './20261009_082909_add_forum_enabled'
import * as migration_20261009_125057_add_discussions from './20261009_125057_add_discussions'
import * as migration_20261012_012355_add_message_version_labels from './20261012_012355_add_message_version_labels'
import * as migration_20261018_072213_combine_lineage from './20261018_072213_combine_lineage'
import * as migration_20261018_095242_combine_draft_context from './20261018_095242_combine_draft_context'
import * as migration_20261019_120000_release_ancestry from './20261019_120000_release_ancestry'
import * as migration_20261019_211325_worldwide_ids from './20261019_211325_worldwide_ids'
import * as migration_20261020_092934_advanced_tools from './20261020_092934_advanced_tools'
import * as migration_20261024_094011_native_lock_scope from './20261024_094011_native_lock_scope'
import * as migration_20261026_103510_lesson_releases_1a from './20261026_103510_lesson_releases_1a'
import * as migration_20261026_195602_school_name from './20261026_195602_school_name'
import * as migration_20261029_102600_worldwide_ids_part2 from './20261029_102600_worldwide_ids_part2'
import * as migration_20261101_002353_reset_code from './20261101_002353_reset_code'
import * as migration_20261126_160433_rubric_below_expectations from './20261126_160433_rubric_below_expectations'
import * as migration_20261127_165205_supporting_files from './20261127_165205_supporting_files'
import * as migration_20261128_040000_deck_records from './20261128_040000_deck_records'
import * as migration_20261128_050000_deck_edit_recovery from './20261128_050000_deck_edit_recovery'
import * as migration_20261128_060000_edit_recovery_source_check from './20261128_060000_edit_recovery_source_check'
import * as migration_20261129_120000_supporting_files_storage from './20261129_120000_supporting_files_storage'
import * as migration_20261129_150000_deck_version_plan_lesson_title from './20261129_150000_deck_version_plan_lesson_title'
import * as migration_20261130_231907_deck_version_aids from './20261130_231907_deck_version_aids'
import * as migration_20261201_184243_deck_spec_cfu from './20261201_184243_deck_spec_cfu'
import * as migration_20261202_224231_getting_started from './20261202_224231_getting_started'
import * as migration_20261203_211001_deck_worldwide_identity from './20261203_211001_deck_worldwide_identity'
import * as migration_20261205_040000_ares_r2_identity from './20261205_040000_ares_r2_identity'
import * as migration_20261207_050000_prewarm_deck_artifacts_task from './20261207_050000_prewarm_deck_artifacts_task'
import * as migration_20261207_120000_presentation_references from './20261207_120000_presentation_references'
import * as migration_20261208_160324_lesson_document_attachments from './20261208_160324_lesson_document_attachments'
import * as migration_20261209_031239_ares_lesson_retirement from './20261209_031239_ares_lesson_retirement'
import * as migration_20261210_002048_account_confirmation from './20261210_002048_account_confirmation'
import * as migration_20261210_002049_teacher_first_sign_in from './20261210_002049_teacher_first_sign_in'
import * as migration_20261210_031500_recently_deleted from './20261210_031500_recently_deleted'
import * as migration_20261210_040112_deck_ares_ids from './20261210_040112_deck_ares_ids'
import * as migration_20261210_193711_editing_access_requests from './20261210_193711_editing_access_requests'
import * as migration_20261211_063653_deck_pilot_cfu from './20261211_063653_deck_pilot_cfu'
import * as migration_20261211_200951_tour_seen from './20261211_200951_tour_seen'
import * as migration_20261211_210000_email_outcome from './20261211_210000_email_outcome'
import * as migration_20261211_220000_warm_lesson_plans_task from './20261211_220000_warm_lesson_plans_task'
import * as migration_20261212_055423_deck_goals_caption from './20261212_055423_deck_goals_caption'
import * as migration_20261212_153958_school_setup from './20261212_153958_school_setup'
import * as migration_20261212_153959_school_hardware from './20261212_153959_school_hardware'
import * as migration_20261212_170000_version_rounds from './20261212_170000_version_rounds'
import * as migration_20261213_004735_school_setup_steps from './20261213_004735_school_setup_steps'
import * as migration_20261213_120000_ares_upload_task from './20261213_120000_ares_upload_task'
import * as migration_20261213_130000_backup_browser_jobs from './20261213_130000_backup_browser_jobs'
import * as migration_20261213_140000_backup_setup_jobs from './20261213_140000_backup_setup_jobs'
import * as migration_20261214_012146_official_change_source from './20261214_012146_official_change_source'
import * as migration_20261214_200207_deck_summary_teacher_only from './20261214_200207_deck_summary_teacher_only'
import * as migration_20261214_234709_usage_counts from './20261214_234709_usage_counts'
import * as migration_20261215_014527_term_dates from './20261215_014527_term_dates'
import * as migration_20261215_120000_online_school from './20261215_120000_online_school'
import * as migration_20261216_030553_teaching_subjects from './20261216_030553_teaching_subjects'
import * as migration_20261217_223300_recently_deleted_replaced from './20261217_223300_recently_deleted_replaced'
import * as migration_20261218_210000_school_address from './20261218_210000_school_address'
import * as migration_20261219_063000_initial_teacher_password from './20261219_063000_initial_teacher_password'
import * as migration_20261220_145837_presentation_favorites from './20261220_145837_presentation_favorites'
import * as migration_20261221_100000_classroom_manager from './20261221_100000_classroom_manager'
import * as migration_20261221_150000_deleted_staff from './20261221_150000_deleted_staff'
import * as migration_20261222_024427_classroom_keys from './20261222_024427_classroom_keys'
import * as migration_20261223_015041_recently_deleted_details from './20261223_015041_recently_deleted_details'
import * as migration_20261223_110625_ares_document_ids from './20261223_110625_ares_document_ids'
import * as migration_20261223_181000_document_id_fingerprints from './20261223_181000_document_id_fingerprints'
import * as migration_20261223_230448_forum_post_details from './20261223_230448_forum_post_details'
import * as migration_20261224_010134_topic_handled from './20261224_010134_topic_handled'
import * as migration_20261224_022058_feedback_notes from './20261224_022058_feedback_notes'
import * as migration_20261224_025155_deck_document_ids from './20261224_025155_deck_document_ids'
import * as migration_20261224_155734_supporting_document_ids from './20261224_155734_supporting_document_ids'
import * as migration_20261225_063503_discussion_author_actions from './20261225_063503_discussion_author_actions'
import * as migration_20261225_120000_forum_post_usage_keys from './20261225_120000_forum_post_usage_keys'
import * as migration_20261225_224829_deck_slide_fields from './20261225_224829_deck_slide_fields'
import * as migration_20261226_053025_deck_handout_drawings from './20261226_053025_deck_handout_drawings'
import * as migration_20261226_163702_saved_version_changes from './20261226_163702_saved_version_changes'
import * as migration_20261226_213021_plan_saved_changes from './20261226_213021_plan_saved_changes'
import * as migration_20261227_145626_curation_approval from './20261227_145626_curation_approval'
import * as migration_20261230_130000_backup_setup_recovery_choices from './20261230_130000_backup_setup_recovery_choices'
import * as migration_20270102_085648_discussion_original_slide from './20270102_085648_discussion_original_slide'

export const migrations = [
  {
    up: migration_20260608_024132_initial.up,
    down: migration_20260608_024132_initial.down,
    name: '20260608_024132_initial',
  },
  {
    up: migration_20260608_145602_lesson_entities.up,
    down: migration_20260608_145602_lesson_entities.down,
    name: '20260608_145602_lesson_entities',
  },
  {
    up: migration_20260608_224715_bundle_versioning.up,
    down: migration_20260608_224715_bundle_versioning.down,
    name: '20260608_224715_bundle_versioning',
  },
  {
    up: migration_20260609_164927_subjectgrade_unique_drop_media.up,
    down: migration_20260609_164927_subjectgrade_unique_drop_media.down,
    name: '20260609_164927_subjectgrade_unique_drop_media',
  },
  {
    up: migration_20260609_170000_drop_subject_slug.up,
    down: migration_20260609_170000_drop_subject_slug.down,
    name: '20260609_170000_drop_subject_slug',
  },
  {
    up: migration_20260622_210554_add_unit_fields.up,
    down: migration_20260622_210554_add_unit_fields.down,
    name: '20260622_210554_add_unit_fields',
  },
  {
    up: migration_20260623_151918_add_payload_jobs.up,
    down: migration_20260623_151918_add_payload_jobs.down,
    name: '20260623_151918_add_payload_jobs',
  },
  {
    up: migration_20260624_221905_official_version_model.up,
    down: migration_20260624_221905_official_version_model.down,
    name: '20260624_221905_official_version_model',
  },
  {
    up: migration_20260625_125532_drop_lesson_bundles.up,
    down: migration_20260625_125532_drop_lesson_bundles.down,
    name: '20260625_125532_drop_lesson_bundles',
  },
  {
    up: migration_20260628_154237_add_version_semver_unique.up,
    down: migration_20260628_154237_add_version_semver_unique.down,
    name: '20260628_154237_add_version_semver_unique',
  },
  {
    up: migration_20260629_213000_add_rate_limit_counters.up,
    down: migration_20260629_213000_add_rate_limit_counters.down,
    name: '20260629_213000_add_rate_limit_counters',
  },
  {
    up: migration_20260702_015014_add_version_author.up,
    down: migration_20260702_015014_add_version_author.down,
    name: '20260702_015014_add_version_author',
  },
  {
    up: migration_20260702_194849_add_favorites.up,
    down: migration_20260702_194849_add_favorites.down,
    name: '20260702_194849_add_favorites',
  },
  {
    up: migration_20260702_230926_add_email_task.up,
    down: migration_20260702_230926_add_email_task.down,
    name: '20260702_230926_add_email_task',
  },
  {
    up: migration_20260703_041716_add_messaging.up,
    down: migration_20260703_041716_add_messaging.down,
    name: '20260703_041716_add_messaging',
  },
  {
    up: migration_20260706_175339_favorites_per_version.up,
    down: migration_20260706_175339_favorites_per_version.down,
    name: '20260706_175339_favorites_per_version',
  },
  {
    up: migration_20260710_041621_add_email_verification.up,
    down: migration_20260710_041621_add_email_verification.down,
    name: '20260710_041621_add_email_verification',
  },
  {
    up: migration_20260719_185124_ares_resource_links_cutover.up,
    down: migration_20260719_185124_ares_resource_links_cutover.down,
    name: '20260719_185124_ares_resource_links_cutover',
  },
  {
    up: migration_20260719_210359_resource_links_child_rows.up,
    down: migration_20260719_210359_resource_links_child_rows.down,
    name: '20260719_210359_resource_links_child_rows',
  },
  {
    up: migration_20260721_025518_add_password_reset_email_task.up,
    down: migration_20260721_025518_add_password_reset_email_task.down,
    name: '20260721_025518_add_password_reset_email_task',
  },
  {
    up: migration_20260806_185943_add_edit_recovery.up,
    down: migration_20260806_185943_add_edit_recovery.down,
    name: '20260806_185943_add_edit_recovery',
  },
  {
    up: migration_20260812_180000_dedupe_pending_export_jobs.up,
    down: migration_20260812_180000_dedupe_pending_export_jobs.down,
    name: '20260812_180000_dedupe_pending_export_jobs',
  },
  {
    up: migration_20260814_235248_add_public_publication.up,
    down: migration_20260814_235248_add_public_publication.down,
    name: '20260814_235248_add_public_publication',
  },
  {
    up: migration_20260817_141942_add_sign_in_disabled.up,
    down: migration_20260817_141942_add_sign_in_disabled.down,
    name: '20260817_141942_add_sign_in_disabled',
  },
  {
    up: migration_20260820_223208_add_assignment_provenance.up,
    down: migration_20260820_223208_add_assignment_provenance.down,
    name: '20260820_223208_add_assignment_provenance',
  },
  {
    up: migration_20260821_234341_add_system_settings.up,
    down: migration_20260821_234341_add_system_settings.down,
    name: '20260821_234341_add_system_settings',
  },
  {
    up: migration_20260822_011614_drop_outbound_email_flag.up,
    down: migration_20260822_011614_drop_outbound_email_flag.down,
    name: '20260822_011614_drop_outbound_email_flag',
  },
  {
    up: migration_20260919_222201_add_reset_password_requested_at.up,
    down: migration_20260919_222201_add_reset_password_requested_at.down,
    name: '20260919_222201_add_reset_password_requested_at',
  },
  {
    up: migration_20261009_082909_add_forum_enabled.up,
    down: migration_20261009_082909_add_forum_enabled.down,
    name: '20261009_082909_add_forum_enabled',
  },
  {
    up: migration_20261009_125057_add_discussions.up,
    down: migration_20261009_125057_add_discussions.down,
    name: '20261009_125057_add_discussions',
  },
  {
    up: migration_20261012_012355_add_message_version_labels.up,
    down: migration_20261012_012355_add_message_version_labels.down,
    name: '20261012_012355_add_message_version_labels',
  },
  {
    up: migration_20261018_072213_combine_lineage.up,
    down: migration_20261018_072213_combine_lineage.down,
    name: '20261018_072213_combine_lineage',
  },
  {
    up: migration_20261018_095242_combine_draft_context.up,
    down: migration_20261018_095242_combine_draft_context.down,
    name: '20261018_095242_combine_draft_context',
  },
  {
    up: migration_20261019_120000_release_ancestry.up,
    down: migration_20261019_120000_release_ancestry.down,
    name: '20261019_120000_release_ancestry',
  },
  {
    up: migration_20261019_211325_worldwide_ids.up,
    down: migration_20261019_211325_worldwide_ids.down,
    name: '20261019_211325_worldwide_ids',
  },
  {
    up: migration_20261020_092934_advanced_tools.up,
    down: migration_20261020_092934_advanced_tools.down,
    name: '20261020_092934_advanced_tools',
  },
  {
    up: migration_20261024_094011_native_lock_scope.up,
    down: migration_20261024_094011_native_lock_scope.down,
    name: '20261024_094011_native_lock_scope',
  },
  {
    up: migration_20261026_103510_lesson_releases_1a.up,
    down: migration_20261026_103510_lesson_releases_1a.down,
    name: '20261026_103510_lesson_releases_1a',
  },
  {
    up: migration_20261026_195602_school_name.up,
    down: migration_20261026_195602_school_name.down,
    name: '20261026_195602_school_name',
  },
  {
    up: migration_20261029_102600_worldwide_ids_part2.up,
    down: migration_20261029_102600_worldwide_ids_part2.down,
    name: '20261029_102600_worldwide_ids_part2',
  },
  {
    up: migration_20261101_002353_reset_code.up,
    down: migration_20261101_002353_reset_code.down,
    name: '20261101_002353_reset_code',
  },
  {
    up: migration_20261126_160433_rubric_below_expectations.up,
    down: migration_20261126_160433_rubric_below_expectations.down,
    name: '20261126_160433_rubric_below_expectations',
  },
  {
    up: migration_20261127_165205_supporting_files.up,
    down: migration_20261127_165205_supporting_files.down,
    name: '20261127_165205_supporting_files',
  },
  {
    up: migration_20261128_040000_deck_records.up,
    down: migration_20261128_040000_deck_records.down,
    name: '20261128_040000_deck_records',
  },
  {
    up: migration_20261128_050000_deck_edit_recovery.up,
    down: migration_20261128_050000_deck_edit_recovery.down,
    name: '20261128_050000_deck_edit_recovery',
  },
  {
    up: migration_20261128_060000_edit_recovery_source_check.up,
    down: migration_20261128_060000_edit_recovery_source_check.down,
    name: '20261128_060000_edit_recovery_source_check',
  },
  {
    up: migration_20261129_120000_supporting_files_storage.up,
    down: migration_20261129_120000_supporting_files_storage.down,
    name: '20261129_120000_supporting_files_storage',
  },
  {
    up: migration_20261129_150000_deck_version_plan_lesson_title.up,
    down: migration_20261129_150000_deck_version_plan_lesson_title.down,
    name: '20261129_150000_deck_version_plan_lesson_title',
  },
  {
    up: migration_20261130_231907_deck_version_aids.up,
    down: migration_20261130_231907_deck_version_aids.down,
    name: '20261130_231907_deck_version_aids',
  },
  {
    up: migration_20261201_184243_deck_spec_cfu.up,
    down: migration_20261201_184243_deck_spec_cfu.down,
    name: '20261201_184243_deck_spec_cfu',
  },
  {
    up: migration_20261202_224231_getting_started.up,
    down: migration_20261202_224231_getting_started.down,
    name: '20261202_224231_getting_started',
  },
  {
    up: migration_20261203_211001_deck_worldwide_identity.up,
    down: migration_20261203_211001_deck_worldwide_identity.down,
    name: '20261203_211001_deck_worldwide_identity',
  },
  {
    up: migration_20261205_040000_ares_r2_identity.up,
    down: migration_20261205_040000_ares_r2_identity.down,
    name: '20261205_040000_ares_r2_identity',
  },
  {
    up: migration_20261207_050000_prewarm_deck_artifacts_task.up,
    down: migration_20261207_050000_prewarm_deck_artifacts_task.down,
    name: '20261207_050000_prewarm_deck_artifacts_task',
  },
  {
    up: migration_20261207_120000_presentation_references.up,
    down: migration_20261207_120000_presentation_references.down,
    name: '20261207_120000_presentation_references',
  },
  {
    up: migration_20261208_160324_lesson_document_attachments.up,
    down: migration_20261208_160324_lesson_document_attachments.down,
    name: '20261208_160324_lesson_document_attachments',
  },
  {
    up: migration_20261209_031239_ares_lesson_retirement.up,
    down: migration_20261209_031239_ares_lesson_retirement.down,
    name: '20261209_031239_ares_lesson_retirement',
  },
  {
    up: migration_20261210_002048_account_confirmation.up,
    down: migration_20261210_002048_account_confirmation.down,
    name: '20261210_002048_account_confirmation',
  },
  {
    up: migration_20261210_002049_teacher_first_sign_in.up,
    down: migration_20261210_002049_teacher_first_sign_in.down,
    name: '20261210_002049_teacher_first_sign_in',
  },
  {
    up: migration_20261210_031500_recently_deleted.up,
    down: migration_20261210_031500_recently_deleted.down,
    name: '20261210_031500_recently_deleted',
  },
  {
    up: migration_20261210_040112_deck_ares_ids.up,
    down: migration_20261210_040112_deck_ares_ids.down,
    name: '20261210_040112_deck_ares_ids',
  },
  {
    up: migration_20261210_193711_editing_access_requests.up,
    down: migration_20261210_193711_editing_access_requests.down,
    name: '20261210_193711_editing_access_requests',
  },
  {
    up: migration_20261211_063653_deck_pilot_cfu.up,
    down: migration_20261211_063653_deck_pilot_cfu.down,
    name: '20261211_063653_deck_pilot_cfu',
  },
  {
    up: migration_20261211_200951_tour_seen.up,
    down: migration_20261211_200951_tour_seen.down,
    name: '20261211_200951_tour_seen',
  },
  {
    up: migration_20261211_210000_email_outcome.up,
    down: migration_20261211_210000_email_outcome.down,
    name: '20261211_210000_email_outcome',
  },
  {
    up: migration_20261211_220000_warm_lesson_plans_task.up,
    down: migration_20261211_220000_warm_lesson_plans_task.down,
    name: '20261211_220000_warm_lesson_plans_task',
  },
  {
    up: migration_20261212_055423_deck_goals_caption.up,
    down: migration_20261212_055423_deck_goals_caption.down,
    name: '20261212_055423_deck_goals_caption',
  },
  {
    up: migration_20261212_153958_school_setup.up,
    down: migration_20261212_153958_school_setup.down,
    name: '20261212_153958_school_setup',
  },
  {
    up: migration_20261212_153959_school_hardware.up,
    down: migration_20261212_153959_school_hardware.down,
    name: '20261212_153959_school_hardware',
  },
  {
    up: migration_20261212_170000_version_rounds.up,
    down: migration_20261212_170000_version_rounds.down,
    name: '20261212_170000_version_rounds',
  },
  {
    up: migration_20261213_004735_school_setup_steps.up,
    down: migration_20261213_004735_school_setup_steps.down,
    name: '20261213_004735_school_setup_steps',
  },
  {
    up: migration_20261213_120000_ares_upload_task.up,
    down: migration_20261213_120000_ares_upload_task.down,
    name: '20261213_120000_ares_upload_task',
  },
  {
    up: migration_20261213_130000_backup_browser_jobs.up,
    down: migration_20261213_130000_backup_browser_jobs.down,
    name: '20261213_130000_backup_browser_jobs',
  },
  {
    up: migration_20261213_140000_backup_setup_jobs.up,
    down: migration_20261213_140000_backup_setup_jobs.down,
    name: '20261213_140000_backup_setup_jobs',
  },
  {
    up: migration_20261214_012146_official_change_source.up,
    down: migration_20261214_012146_official_change_source.down,
    name: '20261214_012146_official_change_source',
  },
  {
    up: migration_20261214_200207_deck_summary_teacher_only.up,
    down: migration_20261214_200207_deck_summary_teacher_only.down,
    name: '20261214_200207_deck_summary_teacher_only',
  },
  {
    up: migration_20261214_234709_usage_counts.up,
    down: migration_20261214_234709_usage_counts.down,
    name: '20261214_234709_usage_counts',
  },
  {
    up: migration_20261215_014527_term_dates.up,
    down: migration_20261215_014527_term_dates.down,
    name: '20261215_014527_term_dates',
  },
  {
    up: migration_20261215_120000_online_school.up,
    down: migration_20261215_120000_online_school.down,
    name: '20261215_120000_online_school',
  },
  {
    up: migration_20261216_030553_teaching_subjects.up,
    down: migration_20261216_030553_teaching_subjects.down,
    name: '20261216_030553_teaching_subjects',
  },
  {
    up: migration_20261217_223300_recently_deleted_replaced.up,
    down: migration_20261217_223300_recently_deleted_replaced.down,
    name: '20261217_223300_recently_deleted_replaced',
  },
  {
    up: migration_20261218_210000_school_address.up,
    down: migration_20261218_210000_school_address.down,
    name: '20261218_210000_school_address',
  },
  {
    up: migration_20261219_063000_initial_teacher_password.up,
    down: migration_20261219_063000_initial_teacher_password.down,
    name: '20261219_063000_initial_teacher_password',
  },
  {
    up: migration_20261220_145837_presentation_favorites.up,
    down: migration_20261220_145837_presentation_favorites.down,
    name: '20261220_145837_presentation_favorites',
  },
  {
    up: migration_20261221_100000_classroom_manager.up,
    down: migration_20261221_100000_classroom_manager.down,
    name: '20261221_100000_classroom_manager',
  },
  {
    up: migration_20261221_150000_deleted_staff.up,
    down: migration_20261221_150000_deleted_staff.down,
    name: '20261221_150000_deleted_staff',
  },
  {
    up: migration_20261222_024427_classroom_keys.up,
    down: migration_20261222_024427_classroom_keys.down,
    name: '20261222_024427_classroom_keys',
  },
  {
    up: migration_20261223_015041_recently_deleted_details.up,
    down: migration_20261223_015041_recently_deleted_details.down,
    name: '20261223_015041_recently_deleted_details',
  },
  {
    up: migration_20261223_110625_ares_document_ids.up,
    down: migration_20261223_110625_ares_document_ids.down,
    name: '20261223_110625_ares_document_ids',
  },
  {
    up: migration_20261223_181000_document_id_fingerprints.up,
    down: migration_20261223_181000_document_id_fingerprints.down,
    name: '20261223_181000_document_id_fingerprints',
  },
  {
    up: migration_20261223_230448_forum_post_details.up,
    down: migration_20261223_230448_forum_post_details.down,
    name: '20261223_230448_forum_post_details',
  },
  {
    up: migration_20261224_010134_topic_handled.up,
    down: migration_20261224_010134_topic_handled.down,
    name: '20261224_010134_topic_handled',
  },
  {
    up: migration_20261224_022058_feedback_notes.up,
    down: migration_20261224_022058_feedback_notes.down,
    name: '20261224_022058_feedback_notes',
  },
  {
    up: migration_20261224_025155_deck_document_ids.up,
    down: migration_20261224_025155_deck_document_ids.down,
    name: '20261224_025155_deck_document_ids',
  },
  {
    up: migration_20261224_155734_supporting_document_ids.up,
    down: migration_20261224_155734_supporting_document_ids.down,
    name: '20261224_155734_supporting_document_ids',
  },
  {
    up: migration_20261225_063503_discussion_author_actions.up,
    down: migration_20261225_063503_discussion_author_actions.down,
    name: '20261225_063503_discussion_author_actions',
  },
  {
    up: migration_20261225_120000_forum_post_usage_keys.up,
    down: migration_20261225_120000_forum_post_usage_keys.down,
    name: '20261225_120000_forum_post_usage_keys',
  },
  {
    up: migration_20261225_224829_deck_slide_fields.up,
    down: migration_20261225_224829_deck_slide_fields.down,
    name: '20261225_224829_deck_slide_fields',
  },
  {
    up: migration_20261226_053025_deck_handout_drawings.up,
    down: migration_20261226_053025_deck_handout_drawings.down,
    name: '20261226_053025_deck_handout_drawings',
  },
  {
    up: migration_20261226_163702_saved_version_changes.up,
    down: migration_20261226_163702_saved_version_changes.down,
    name: '20261226_163702_saved_version_changes',
  },
  {
    up: migration_20261226_213021_plan_saved_changes.up,
    down: migration_20261226_213021_plan_saved_changes.down,
    name: '20261226_213021_plan_saved_changes',
  },
  {
    up: migration_20261227_145626_curation_approval.up,
    down: migration_20261227_145626_curation_approval.down,
    name: '20261227_145626_curation_approval',
  },
  {
    up: migration_20261230_130000_backup_setup_recovery_choices.up,
    down: migration_20261230_130000_backup_setup_recovery_choices.down,
    name: '20261230_130000_backup_setup_recovery_choices',
  },
  {
    up: migration_20270102_085648_discussion_original_slide.up,
    down: migration_20270102_085648_discussion_original_slide.down,
    name: '20270102_085648_discussion_original_slide',
  },
]
