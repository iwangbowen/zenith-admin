-- RLS 强制执行与动态分区策略（custom migration）。
-- 静态策略与 ENABLE ROW LEVEL SECURITY 由 Drizzle schema DSL 在 0001_baseline.sql 生成；
-- drizzle-kit 0.31.11 不生成 FORCE ROW LEVEL SECURITY，也无法表达分区子表策略，故保留此步骤。

ALTER TABLE "public"."ai_agents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."ai_arena_votes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."ai_conversations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."ai_kb_chunks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."ai_kb_documents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."ai_knowledge_bases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."ai_messages" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."ai_prompt_template_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."ai_prompt_templates" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."ai_shared_conversations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."ai_user_settings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."analytics_campaign_deliveries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."analytics_daily_rollup" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."analytics_event_meta" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."analytics_event_overrides" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."analytics_event_quality_daily" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."analytics_experiments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."analytics_identity_map" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."analytics_ingest_daily" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."analytics_ingest_receipts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."analytics_ingest_rejection_daily" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."analytics_saved_reports" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."analytics_segment_campaigns" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."analytics_segment_members" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."analytics_sessions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."analytics_sites" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."analytics_user_profiles" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."analytics_user_segments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."announcement_reads" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."announcement_recipients" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."announcements" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."api_access_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."app_artifacts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."app_webhook_attempts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."app_webhook_deliveries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."app_webhook_subscriptions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."async_task_items" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."async_task_subjects" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."async_tasks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."biz_leaves" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."biz_pay_demos" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."broadcast_campaigns" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."business_files" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."channels" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."chat_conversation_members" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."chat_conversations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."chat_custom_emojis" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."chat_group_invites" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."chat_group_join_requests" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."chat_message_favorites" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."chat_message_reactions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."chat_messages" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."chat_quick_replies" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."chat_scheduled_messages" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."chat_webhooks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."coupons" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."departments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."dict_items" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."dicts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."directory_sync_conflicts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."directory_sync_dept_links" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."directory_sync_run_items" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."directory_sync_runs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."directory_sync_sources" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."directory_sync_user_links" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."domain_event_subjects" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."domain_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."drive_access_requests" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."drive_activities" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."drive_collect_submissions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."drive_file_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."drive_legal_holds" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."drive_node_comments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."drive_node_permissions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."drive_node_profiles" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."drive_node_renditions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."drive_node_stars" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."drive_node_subscriptions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."drive_node_tags" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."drive_node_texts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."drive_nodes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."drive_open_app_grants" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."drive_quota_requests" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."drive_recent_access" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."drive_share_access_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."drive_share_links" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."drive_space_members" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."drive_spaces" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."drive_tags" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."email_send_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."email_templates" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."entity_relation_edges" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."entity_watch_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."entity_watches" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."error_alert_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."error_alert_rules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."error_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."error_group_identities" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."error_groups" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."event_consumer_attempts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."event_consumer_deliveries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."event_outbox" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."export_job_downloads" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."export_jobs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."export_presets" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."identity_access_grant_items" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."identity_access_grants" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."identity_access_request_items" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."identity_access_requests" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."identity_access_review_campaigns" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."identity_access_review_items" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."identity_permission_policies" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."identity_provider_sync_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."identity_role_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."identity_user_permissions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."impersonation_sessions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."in_app_messages" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."in_app_templates" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_alarm_rules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_alarms" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_automation_runs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_automations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_commands" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_device_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_device_group_members" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_device_groups" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_device_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_device_state" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_device_whitelist" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_devices" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_firmwares" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_forward_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_forward_rules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_maintenance_windows" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_ota_task_devices" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_ota_tasks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_product_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_product_properties" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_product_services" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_products" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_schedule_runs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_schedules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_telemetry" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."iot_telemetry_hourly" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."login_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."login_risk_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."managed_files" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."marketing_campaigns" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."marketing_participations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."marketing_prizes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."member_checkin_milestone_awards" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."member_checkins" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."member_coupons" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."member_login_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."member_notifications" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."member_point_accounts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."member_point_batches" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."member_point_transactions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."member_tag_bindings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."member_vip_renewals" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."member_wallet_transactions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."member_wallets" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."members" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."monitor_alert_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."monitor_alert_rules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."mp_accounts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."mp_auto_replies" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."mp_broadcasts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."mp_conditional_menus" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."mp_drafts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."mp_fans" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."mp_kf_accounts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."mp_kf_routing_configs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."mp_kf_session_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."mp_kf_sessions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."mp_materials" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."mp_menus" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."mp_message_templates" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."mp_messages" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."mp_qrcodes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."mp_tags" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."mp_template_send_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."mp_unmatched_keywords" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."notification_dispatches" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."notification_event_overrides" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."notification_outbox" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."notification_outbox_subjects" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."numbering_allocations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."numbering_bindings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."numbering_counters" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."numbering_rules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."numbering_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."oauth2_authorization_codes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."oauth2_clients" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."oauth2_token_families" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."oauth2_tokens" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."oauth2_user_grants" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."operation_log_subjects" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."operation_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."password_reset_tokens" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_apps" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_attempt_requests" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_bank_matches" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_cashier_sessions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_channel_accounts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_channel_configs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_channel_credential_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_contracts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_deduct_plans" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_dispute_replies" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_disputes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_exception_actions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_exceptions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_fee_rules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_fund_reservations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_intents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_journal_lines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_journals" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_ledger_accounts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_link_redemptions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_links" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_method_configs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_notify_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_orders" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_preauths" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_recon_adjustments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_recon_case_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_recon_cases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_recon_runs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_refunds" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_risk_hits" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_risk_reviews" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_risk_rules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_settlement_batches" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_settlement_items" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_settlement_payouts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_sharing_orders" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_sharing_receivers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_sharing_reversals" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_statement_entries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_statement_files" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_statement_periods" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_statements" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_transfers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."positions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."push_send_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."replay_access_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."replay_click_points" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."replay_segments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."replay_sessions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_alert_rules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_asset_templates" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_asset_usage_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_chatbi_messages" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_chatbi_sessions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_dashboard_categories" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_dashboard_comments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_dashboard_embed_tokens" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_dashboard_favorites" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_dashboard_shares" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_dashboard_subscriptions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_dashboard_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_dashboards" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_dataset_execution_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_datasets" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_datasources" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_delivery_attempts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_delivery_runs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_deprecation_notices" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_dq_anomalies" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_dq_rules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_dq_runs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_dq_scores" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_environment_promotions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_environments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_fill_records" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_fill_templates" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_folders" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_materialization_snapshots" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_metrics" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_print_templates" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_publish_approvals" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_query_cost_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_query_quotas" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_resource_acls" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_resource_transfers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_share_access_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_sla_rules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."report_sla_violations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."role_dept_scopes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."role_menus" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."roles" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."rule_asset_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."rule_decision_flows" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."rule_decision_table_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."rule_decision_tables" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."rule_executions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."rule_list_items" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."rule_lists" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."rule_scorecards" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."rule_test_cases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."saml_service_providers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."short_link_clicks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."short_link_daily_stats" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."short_links" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."sms_configs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."sms_send_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."sms_templates" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."source_maps" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."system_settings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."system_settings_revisions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."tenant_identity_providers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."terminal_recordings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."terminal_sessions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."upload_chunks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."upload_session_bindings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."upload_sessions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."user_ai_configs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."user_api_tokens" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."user_dept_scopes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."user_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."user_feedbacks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."user_group_members" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."user_group_roles" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."user_groups" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."user_identity_accounts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."user_menus" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."user_mfa_factors" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."user_oauth_accounts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."user_positions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."user_roles" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."user_signatures" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."user_trusted_devices" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."users" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."wiki_comments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."wiki_doc_favorites" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."wiki_doc_read_receipts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."wiki_doc_subscriptions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."wiki_doc_tags" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."wiki_doc_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."wiki_doc_views" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."wiki_docs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."wiki_review_records" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."wiki_search_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."wiki_space_members" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."wiki_spaces" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."wiki_tags" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."wiki_templates" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_approval_slots" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_attachment_links" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_attachment_uploads" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_automations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_categories" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_comments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_compensation_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_compensations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_connector_invocations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_connectors" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_decision_executions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_definition_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_definitions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_delegations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_event_subscriptions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_forms" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_instance_cycles" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_instance_migrations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_instance_transitions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_instances" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_job_effects" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_job_executions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_jobs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_launch_receipts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_node_activations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_quick_phrases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_saved_views" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_schedules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_sign_groups" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_simulation_cases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_task_consults" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_task_transfers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_task_urges" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_tasks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_templates" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workflow_tokens" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- 分区表（drive_activities / drive_share_access_logs / iot_telemetry）的初始子分区同样启用 RLS，避免绕过父表直接访问子分区。
DO $$
DECLARE
  p record;
  strict_expr text := 'app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL)';
BEGIN
  FOR p IN
    SELECT c.relname
    FROM pg_inherits i
    JOIN pg_class c ON c.oid = i.inhrelid
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
    WHERE i.inhparent IN ('public.drive_activities'::regclass, 'public.drive_share_access_logs'::regclass, 'public.iot_telemetry'::regclass)
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', p.relname);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', p.relname);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', p.relname);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON public.%I FOR ALL TO zenith_app, zenith_readonly USING (%s) WITH CHECK (%s)',
      p.relname, strict_expr, strict_expr
    );
  END LOOP;
END $$;
--> statement-breakpoint
-- SQL 监控扩展视图与重置函数的运行时授权（扩展在 0002 条件创建）
DO $$
BEGIN
  IF to_regclass('public.pg_stat_statements') IS NOT NULL THEN
    GRANT SELECT ON public.pg_stat_statements TO zenith_app;
    BEGIN
      GRANT SELECT ON public.pg_stat_statements TO zenith_readonly;
    EXCEPTION WHEN undefined_object THEN
      NULL;
    END;
  END IF;
  IF to_regprocedure('public.pg_stat_statements_reset(oid,oid,bigint)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION public.pg_stat_statements_reset(oid, oid, bigint) TO zenith_app;
  END IF;
END $$;
