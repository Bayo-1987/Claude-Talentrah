export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      ad_campaigns: {
        Row: {
          created_at: string
          created_by: string
          daily_rate_ngn: number
          ends_on: string | null
          id: string
          job_posting_id: string
          last_charged_on: string | null
          name: string
          organization_id: string
          review_note: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          spent_ngn: number
          starts_on: string
          status: Database["public"]["Enums"]["ad_campaign_status"]
          submitted_at: string | null
          target_employment_type:
            | Database["public"]["Enums"]["employment_type"][]
            | null
          target_locations: string[] | null
          target_seniority:
            | Database["public"]["Enums"]["seniority_level"][]
            | null
          total_budget_ngn: number
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by: string
          daily_rate_ngn: number
          ends_on?: string | null
          id?: string
          job_posting_id: string
          last_charged_on?: string | null
          name: string
          organization_id: string
          review_note?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          spent_ngn?: number
          starts_on?: string
          status?: Database["public"]["Enums"]["ad_campaign_status"]
          submitted_at?: string | null
          target_employment_type?:
            | Database["public"]["Enums"]["employment_type"][]
            | null
          target_locations?: string[] | null
          target_seniority?:
            | Database["public"]["Enums"]["seniority_level"][]
            | null
          total_budget_ngn: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string
          daily_rate_ngn?: number
          ends_on?: string | null
          id?: string
          job_posting_id?: string
          last_charged_on?: string | null
          name?: string
          organization_id?: string
          review_note?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          spent_ngn?: number
          starts_on?: string
          status?: Database["public"]["Enums"]["ad_campaign_status"]
          submitted_at?: string | null
          target_employment_type?:
            | Database["public"]["Enums"]["employment_type"][]
            | null
          target_locations?: string[] | null
          target_seniority?:
            | Database["public"]["Enums"]["seniority_level"][]
            | null
          total_budget_ngn?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "ad_campaigns_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ad_campaigns_job_posting_id_fkey"
            columns: ["job_posting_id"]
            isOneToOne: false
            referencedRelation: "job_postings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ad_campaigns_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ad_campaigns_reviewed_by_fkey"
            columns: ["reviewed_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      ad_events: {
        Row: {
          campaign_id: string
          dedup_bucket: string
          event_type: Database["public"]["Enums"]["ad_event_type"]
          id: string
          job_posting_id: string
          occurred_at: string
          surface: string
          user_id: string
        }
        Insert: {
          campaign_id: string
          dedup_bucket: string
          event_type: Database["public"]["Enums"]["ad_event_type"]
          id?: string
          job_posting_id: string
          occurred_at?: string
          surface?: string
          user_id: string
        }
        Update: {
          campaign_id?: string
          dedup_bucket?: string
          event_type?: Database["public"]["Enums"]["ad_event_type"]
          id?: string
          job_posting_id?: string
          occurred_at?: string
          surface?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "ad_events_campaign_id_fkey"
            columns: ["campaign_id"]
            isOneToOne: false
            referencedRelation: "ad_campaigns"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ad_events_job_posting_id_fkey"
            columns: ["job_posting_id"]
            isOneToOne: false
            referencedRelation: "job_postings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ad_events_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      ad_wallet_ledger: {
        Row: {
          actor_user_id: string | null
          balance_after_ngn: number
          created_at: string
          delta_ngn: number
          id: string
          organization_id: string
          paystack_reference: string | null
          reason: Database["public"]["Enums"]["ad_wallet_reason"]
          related_entity_id: string | null
        }
        Insert: {
          actor_user_id?: string | null
          balance_after_ngn: number
          created_at?: string
          delta_ngn: number
          id?: string
          organization_id: string
          paystack_reference?: string | null
          reason: Database["public"]["Enums"]["ad_wallet_reason"]
          related_entity_id?: string | null
        }
        Update: {
          actor_user_id?: string | null
          balance_after_ngn?: number
          created_at?: string
          delta_ngn?: number
          id?: string
          organization_id?: string
          paystack_reference?: string | null
          reason?: Database["public"]["Enums"]["ad_wallet_reason"]
          related_entity_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "ad_wallet_ledger_actor_user_id_fkey"
            columns: ["actor_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ad_wallet_ledger_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      ad_wallets: {
        Row: {
          balance_ngn: number
          created_at: string
          currency: string
          last_topup_ngn: number | null
          low_balance_notified_at: string | null
          organization_id: string
          updated_at: string
        }
        Insert: {
          balance_ngn?: number
          created_at?: string
          currency?: string
          last_topup_ngn?: number | null
          low_balance_notified_at?: string | null
          organization_id: string
          updated_at?: string
        }
        Update: {
          balance_ngn?: number
          created_at?: string
          currency?: string
          last_topup_ngn?: number | null
          low_balance_notified_at?: string | null
          organization_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "ad_wallets_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: true
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      account_deletions: {
        Row: {
          confirmed_at: string | null
          credits_forfeited: number | null
          hard_delete_after: string | null
          id: string
          profile_id: string
          refund_note: string | null
          refund_policy: string | null
          requested_at: string
          restored_at: string | null
          status: string
          token_expires_at: string
          token_hash: string
        }
        Insert: {
          confirmed_at?: string | null
          credits_forfeited?: number | null
          hard_delete_after?: string | null
          id?: string
          profile_id: string
          refund_note?: string | null
          refund_policy?: string | null
          requested_at?: string
          restored_at?: string | null
          status?: string
          token_expires_at: string
          token_hash: string
        }
        Update: {
          confirmed_at?: string | null
          credits_forfeited?: number | null
          hard_delete_after?: string | null
          id?: string
          profile_id?: string
          refund_note?: string | null
          refund_policy?: string | null
          requested_at?: string
          restored_at?: string | null
          status?: string
          token_expires_at?: string
          token_hash?: string
        }
        Relationships: []
      }
      admin_audit_log: {
        Row: {
          action: string
          admin_email: string | null
          admin_session_id: string | null
          admin_user_id: string | null
          created_at: string
          detail: Json | null
          id: string
          target_id: string | null
          target_table: string | null
        }
        Insert: {
          action: string
          admin_email?: string | null
          admin_session_id?: string | null
          admin_user_id?: string | null
          created_at?: string
          detail?: Json | null
          id?: string
          target_id?: string | null
          target_table?: string | null
        }
        Update: {
          action?: string
          admin_email?: string | null
          admin_session_id?: string | null
          admin_user_id?: string | null
          created_at?: string
          detail?: Json | null
          id?: string
          target_id?: string | null
          target_table?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "admin_audit_log_admin_session_id_fkey"
            columns: ["admin_session_id"]
            isOneToOne: false
            referencedRelation: "admin_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "admin_audit_log_admin_user_id_fkey"
            columns: ["admin_user_id"]
            isOneToOne: false
            referencedRelation: "admin_users"
            referencedColumns: ["id"]
          },
        ]
      }
      admin_message_events: {
        Row: {
          actor_admin_id: string | null
          actor_email: string | null
          at: string
          detail: Json
          event: string
          flag_state: number | null
          id: string
          message_id: string | null
        }
        Insert: {
          actor_admin_id?: string | null
          actor_email?: string | null
          at?: string
          detail?: Json
          event: string
          flag_state?: number | null
          id?: string
          message_id?: string | null
        }
        Update: {
          actor_admin_id?: string | null
          actor_email?: string | null
          at?: string
          detail?: Json
          event?: string
          flag_state?: number | null
          id?: string
          message_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "admin_message_events_message_id_fkey"
            columns: ["message_id"]
            isOneToOne: false
            referencedRelation: "admin_messages"
            referencedColumns: ["id"]
          },
        ]
      }
      admin_message_recipients: {
        Row: {
          email_outcome: string | null
          id: string
          message_id: string
          push_outcome: string | null
          to_email: boolean
          to_inapp: boolean
          to_push: boolean
          user_id: string
        }
        Insert: {
          email_outcome?: string | null
          id?: string
          message_id: string
          push_outcome?: string | null
          to_email?: boolean
          to_inapp?: boolean
          to_push?: boolean
          user_id: string
        }
        Update: {
          email_outcome?: string | null
          id?: string
          message_id?: string
          push_outcome?: string | null
          to_email?: boolean
          to_inapp?: boolean
          to_push?: boolean
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "admin_message_recipients_message_id_fkey"
            columns: ["message_id"]
            isOneToOne: false
            referencedRelation: "admin_messages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "admin_message_recipients_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      admin_messages: {
        Row: {
          approved_by: string | null
          approved_by_email: string | null
          audience_count: number
          body: string
          channels: string[]
          consent_line: string | null
          created_at: string
          created_by: string | null
          created_by_email: string
          failed_count: number
          id: string
          kind: string
          kind_confirmed_by_approver: string | null
          link_path: string | null
          requires_approval: boolean
          segment_key: string
          segment_params: Json
          sent_count: number
          sent_started_at: string | null
          skipped_count: number
          status: string
          title: string
        }
        Insert: {
          approved_by?: string | null
          approved_by_email?: string | null
          audience_count?: number
          body: string
          channels: string[]
          consent_line?: string | null
          created_at?: string
          created_by?: string | null
          created_by_email: string
          failed_count?: number
          id?: string
          kind: string
          kind_confirmed_by_approver?: string | null
          link_path?: string | null
          requires_approval?: boolean
          segment_key: string
          segment_params?: Json
          sent_count?: number
          sent_started_at?: string | null
          skipped_count?: number
          status?: string
          title: string
        }
        Update: {
          approved_by?: string | null
          approved_by_email?: string | null
          audience_count?: number
          body?: string
          channels?: string[]
          consent_line?: string | null
          created_at?: string
          created_by?: string | null
          created_by_email?: string
          failed_count?: number
          id?: string
          kind?: string
          kind_confirmed_by_approver?: string | null
          link_path?: string | null
          requires_approval?: boolean
          segment_key?: string
          segment_params?: Json
          sent_count?: number
          sent_started_at?: string | null
          skipped_count?: number
          status?: string
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "admin_messages_approved_by_fkey"
            columns: ["approved_by"]
            isOneToOne: false
            referencedRelation: "admin_users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "admin_messages_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "admin_users"
            referencedColumns: ["id"]
          },
        ]
      }
      admin_role_permissions: {
        Row: {
          permission: Database["public"]["Enums"]["admin_permission"]
          role_id: string
        }
        Insert: {
          permission: Database["public"]["Enums"]["admin_permission"]
          role_id: string
        }
        Update: {
          permission?: Database["public"]["Enums"]["admin_permission"]
          role_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "admin_role_permissions_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "admin_roles"
            referencedColumns: ["id"]
          },
        ]
      }
      admin_roles: {
        Row: {
          created_at: string
          id: string
          is_builtin: boolean
          name: string
        }
        Insert: {
          created_at?: string
          id?: string
          is_builtin?: boolean
          name: string
        }
        Update: {
          created_at?: string
          id?: string
          is_builtin?: boolean
          name?: string
        }
        Relationships: []
      }
      admin_sessions: {
        Row: {
          admin_user_id: string
          created_at: string
          expires_at: string
          id: string
          ip: string | null
          last_seen_at: string
          revoked_at: string | null
          token_hash: string
          user_agent: string | null
        }
        Insert: {
          admin_user_id: string
          created_at?: string
          expires_at: string
          id?: string
          ip?: string | null
          last_seen_at?: string
          revoked_at?: string | null
          token_hash: string
          user_agent?: string | null
        }
        Update: {
          admin_user_id?: string
          created_at?: string
          expires_at?: string
          id?: string
          ip?: string | null
          last_seen_at?: string
          revoked_at?: string | null
          token_hash?: string
          user_agent?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "admin_sessions_admin_user_id_fkey"
            columns: ["admin_user_id"]
            isOneToOne: false
            referencedRelation: "admin_users"
            referencedColumns: ["id"]
          },
        ]
      }
      admin_users: {
        Row: {
          created_at: string
          disabled_at: string | null
          display_name: string | null
          email: string
          id: string
          last_login_at: string | null
          role: string
          role_id: string | null
        }
        Insert: {
          created_at?: string
          disabled_at?: string | null
          display_name?: string | null
          email: string
          id: string
          last_login_at?: string | null
          role?: string
          role_id?: string | null
        }
        Update: {
          created_at?: string
          disabled_at?: string | null
          display_name?: string | null
          email?: string
          id?: string
          last_login_at?: string | null
          role?: string
          role_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "admin_users_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "admin_roles"
            referencedColumns: ["id"]
          },
        ]
      }
      anonymous_demo_attempts: {
        Row: {
          created_at: string
          error_class: string | null
          id: string
          ip_rule_active: boolean
          outcome: string
          reason: string | null
        }
        Insert: {
          created_at?: string
          error_class?: string | null
          id?: string
          ip_rule_active?: boolean
          outcome: string
          reason?: string | null
        }
        Update: {
          created_at?: string
          error_class?: string | null
          id?: string
          ip_rule_active?: boolean
          outcome?: string
          reason?: string | null
        }
        Relationships: []
      }
      anonymous_demo_daily: {
        Row: {
          day: string
          runs: number
        }
        Insert: {
          day: string
          runs?: number
        }
        Update: {
          day?: string
          runs?: number
        }
        Relationships: []
      }
      anonymous_demo_runs: {
        Row: {
          created_at: string
          id: string
          ip_hash: string | null
          visitor_id: string | null
        }
        Insert: {
          created_at?: string
          id?: string
          ip_hash?: string | null
          visitor_id?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          ip_hash?: string | null
          visitor_id?: string | null
        }
        Relationships: []
      }
      anonymous_rate_limits: {
        Row: {
          bucket: string
          rate_key: string
          request_count: number
          window_start: string
        }
        Insert: {
          bucket: string
          rate_key: string
          request_count?: number
          window_start: string
        }
        Update: {
          bucket?: string
          rate_key?: string
          request_count?: number
          window_start?: string
        }
        Relationships: []
      }
      api_rate_limits: {
        Row: {
          bucket: string
          request_count: number
          user_id: string
          window_start: string
        }
        Insert: {
          bucket: string
          request_count?: number
          user_id: string
          window_start: string
        }
        Update: {
          bucket?: string
          request_count?: number
          user_id?: string
          window_start?: string
        }
        Relationships: [
          {
            foreignKeyName: "api_rate_limits_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      applicant_messages: {
        Row: {
          application_id: string | null
          body: string
          created_at: string
          failure_reason: string | null
          id: string
          job_posting_id: string | null
          kind: string
          organization_id: string
          sender_user_id: string | null
          sent_at: string | null
          status: string
          subject: string
        }
        Insert: {
          application_id?: string | null
          body: string
          created_at?: string
          failure_reason?: string | null
          id?: string
          job_posting_id?: string | null
          kind: string
          organization_id: string
          sender_user_id?: string | null
          sent_at?: string | null
          status?: string
          subject: string
        }
        Update: {
          application_id?: string | null
          body?: string
          created_at?: string
          failure_reason?: string | null
          id?: string
          job_posting_id?: string | null
          kind?: string
          organization_id?: string
          sender_user_id?: string | null
          sent_at?: string | null
          status?: string
          subject?: string
        }
        Relationships: [
          {
            foreignKeyName: "applicant_messages_application_id_fkey"
            columns: ["application_id"]
            isOneToOne: false
            referencedRelation: "applications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "applicant_messages_job_posting_id_fkey"
            columns: ["job_posting_id"]
            isOneToOne: false
            referencedRelation: "job_postings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "applicant_messages_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "applicant_messages_sender_user_id_fkey"
            columns: ["sender_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      apply_link_clicks: {
        Row: {
          clicks: number
          day: string
          job_posting_id: string
        }
        Insert: {
          clicks?: number
          day: string
          job_posting_id: string
        }
        Update: {
          clicks?: number
          day?: string
          job_posting_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "apply_link_clicks_job_posting_id_fkey"
            columns: ["job_posting_id"]
            isOneToOne: false
            referencedRelation: "job_postings"
            referencedColumns: ["id"]
          },
        ]
      }
      application_assessment_response_files: {
        Row: {
          application_assessment_submission_id: string
          byte_size: number
          created_at: string
          file_path: string
          id: string
          organization_id: string
          original_filename: string
        }
        Insert: {
          application_assessment_submission_id: string
          byte_size: number
          created_at?: string
          file_path: string
          id?: string
          organization_id: string
          original_filename: string
        }
        Update: {
          application_assessment_submission_id?: string
          byte_size?: number
          created_at?: string
          file_path?: string
          id?: string
          organization_id?: string
          original_filename?: string
        }
        Relationships: [
          {
            foreignKeyName: "application_assessment_response_files_submission_id_fkey"
            columns: ["application_assessment_submission_id"]
            isOneToOne: false
            referencedRelation: "application_assessment_submissions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "application_assessment_response_files_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      application_assessment_submissions: {
        Row: {
          application_id: string
          created_at: string
          id: string
          job_posting_id: string
          organization_id: string
          response_link: string | null
          response_text: string | null
          submitted_at: string
        }
        Insert: {
          application_id: string
          created_at?: string
          id?: string
          job_posting_id: string
          organization_id: string
          response_link?: string | null
          response_text?: string | null
          submitted_at?: string
        }
        Update: {
          application_id?: string
          created_at?: string
          id?: string
          job_posting_id?: string
          organization_id?: string
          response_link?: string | null
          response_text?: string | null
          submitted_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "application_assessment_submissions_application_id_fkey"
            columns: ["application_id"]
            isOneToOne: true
            referencedRelation: "applications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "application_assessment_submissions_job_posting_id_fkey"
            columns: ["job_posting_id"]
            isOneToOne: false
            referencedRelation: "job_postings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "application_assessment_submissions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      application_screening_answers: {
        Row: {
          answer_number: number | null
          answer_text: string | null
          answer_yes_no: boolean | null
          application_id: string
          created_at: string
          farah_review_status: string | null
          farah_summary: string | null
          farah_tier: string | null
          id: string
          passed: boolean
          question_id: string
        }
        Insert: {
          answer_number?: number | null
          answer_text?: string | null
          answer_yes_no?: boolean | null
          application_id: string
          created_at?: string
          farah_review_status?: string | null
          farah_summary?: string | null
          farah_tier?: string | null
          id?: string
          passed: boolean
          question_id: string
        }
        Update: {
          answer_number?: number | null
          answer_text?: string | null
          answer_yes_no?: boolean | null
          application_id?: string
          created_at?: string
          farah_review_status?: string | null
          farah_summary?: string | null
          farah_tier?: string | null
          id?: string
          passed?: boolean
          question_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "application_screening_answers_application_id_fkey"
            columns: ["application_id"]
            isOneToOne: false
            referencedRelation: "applications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "application_screening_answers_question_id_fkey"
            columns: ["question_id"]
            isOneToOne: false
            referencedRelation: "job_posting_screening_questions"
            referencedColumns: ["id"]
          },
        ]
      }
      application_stage_events: {
        Row: {
          application_id: string
          changed_at: string
          id: string
          stage: Database["public"]["Enums"]["application_stage"]
          user_id: string
        }
        Insert: {
          application_id: string
          changed_at?: string
          id?: string
          stage: Database["public"]["Enums"]["application_stage"]
          user_id: string
        }
        Update: {
          application_id?: string
          changed_at?: string
          id?: string
          stage?: Database["public"]["Enums"]["application_stage"]
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "application_stage_events_application_id_fkey"
            columns: ["application_id"]
            isOneToOne: false
            referencedRelation: "applications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "application_stage_events_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      applications: {
        Row: {
          applied_at: string | null
          cover_letter_id: string | null
          cover_letter_snapshot: Json | null
          created_at: string
          id: string
          job_posting_id: string | null
          manual_job_snapshot: Json | null
          notes: string | null
          resume_id: string | null
          resume_snapshot: Json | null
          screening_passed: boolean | null
          source: Database["public"]["Enums"]["application_source"]
          stage: Database["public"]["Enums"]["application_stage"]
          updated_at: string
          user_id: string
        }
        Insert: {
          applied_at?: string | null
          cover_letter_id?: string | null
          cover_letter_snapshot?: Json | null
          created_at?: string
          id?: string
          job_posting_id?: string | null
          manual_job_snapshot?: Json | null
          notes?: string | null
          resume_id?: string | null
          resume_snapshot?: Json | null
          screening_passed?: boolean | null
          source?: Database["public"]["Enums"]["application_source"]
          stage?: Database["public"]["Enums"]["application_stage"]
          updated_at?: string
          user_id: string
        }
        Update: {
          applied_at?: string | null
          cover_letter_id?: string | null
          cover_letter_snapshot?: Json | null
          created_at?: string
          id?: string
          job_posting_id?: string | null
          manual_job_snapshot?: Json | null
          notes?: string | null
          resume_id?: string | null
          resume_snapshot?: Json | null
          screening_passed?: boolean | null
          source?: Database["public"]["Enums"]["application_source"]
          stage?: Database["public"]["Enums"]["application_stage"]
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "applications_cover_letter_id_fkey"
            columns: ["cover_letter_id"]
            isOneToOne: false
            referencedRelation: "resumes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "applications_job_posting_id_fkey"
            columns: ["job_posting_id"]
            isOneToOne: false
            referencedRelation: "job_postings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "applications_resume_id_fkey"
            columns: ["resume_id"]
            isOneToOne: false
            referencedRelation: "resumes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "applications_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      auto_apply_queue: {
        Row: {
          application_id: string | null
          credits_spent: number
          decided_at: string | null
          id: string
          job_posting_id: string
          match_score: number
          queued_at: string
          source_type: Database["public"]["Enums"]["job_source_type"]
          status: Database["public"]["Enums"]["auto_apply_status"]
          tier: string
          user_id: string
        }
        Insert: {
          application_id?: string | null
          credits_spent?: number
          decided_at?: string | null
          id?: string
          job_posting_id: string
          match_score: number
          queued_at?: string
          source_type: Database["public"]["Enums"]["job_source_type"]
          status?: Database["public"]["Enums"]["auto_apply_status"]
          tier: string
          user_id: string
        }
        Update: {
          application_id?: string | null
          credits_spent?: number
          decided_at?: string | null
          id?: string
          job_posting_id?: string
          match_score?: number
          queued_at?: string
          source_type?: Database["public"]["Enums"]["job_source_type"]
          status?: Database["public"]["Enums"]["auto_apply_status"]
          tier?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "auto_apply_queue_application_id_fkey"
            columns: ["application_id"]
            isOneToOne: false
            referencedRelation: "applications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "auto_apply_queue_job_posting_id_fkey"
            columns: ["job_posting_id"]
            isOneToOne: false
            referencedRelation: "job_postings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "auto_apply_queue_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      auto_apply_settings: {
        Row: {
          created_at: string
          enabled: boolean
          enabled_at: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          enabled?: boolean
          enabled_at?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          enabled?: boolean
          enabled_at?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "auto_apply_settings_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      blog_posts: {
        Row: {
          author: string
          body: string
          created_at: string
          created_by: string | null
          description: string
          id: string
          published_at: string | null
          slug: string
          status: string
          title: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          author: string
          body: string
          created_at?: string
          created_by?: string | null
          description: string
          id?: string
          published_at?: string | null
          slug: string
          status?: string
          title: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          author?: string
          body?: string
          created_at?: string
          created_by?: string | null
          description?: string
          id?: string
          published_at?: string | null
          slug?: string
          status?: string
          title?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "blog_posts_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "admin_users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "blog_posts_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "admin_users"
            referencedColumns: ["id"]
          },
        ]
      }
      ci_test_locks: {
        Row: {
          acquired_at: string
          expires_at: string
          holder: string
          name: string
        }
        Insert: {
          acquired_at?: string
          expires_at: string
          holder: string
          name: string
        }
        Update: {
          acquired_at?: string
          expires_at?: string
          holder?: string
          name?: string
        }
        Relationships: []
      }
      country_default_events: {
        Row: {
          country_state: string
          created_at: string
          event_type: string
          id: string
          job_posting_id: string | null
          tab: string | null
          user_id: string
        }
        Insert: {
          country_state: string
          created_at?: string
          event_type: string
          id?: string
          job_posting_id?: string | null
          tab?: string | null
          user_id: string
        }
        Update: {
          country_state?: string
          created_at?: string
          event_type?: string
          id?: string
          job_posting_id?: string | null
          tab?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "country_default_events_job_posting_id_fkey"
            columns: ["job_posting_id"]
            isOneToOne: false
            referencedRelation: "job_postings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "country_default_events_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      course_recommendation_clicks: {
        Row: {
          clicked_at: string
          id: string
          recommendation_id: string | null
          skill_tag: string
          source: string
          user_id: string | null
        }
        Insert: {
          clicked_at?: string
          id?: string
          recommendation_id?: string | null
          skill_tag: string
          source: string
          user_id?: string | null
        }
        Update: {
          clicked_at?: string
          id?: string
          recommendation_id?: string | null
          skill_tag?: string
          source?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "course_recommendation_clicks_recommendation_id_fkey"
            columns: ["recommendation_id"]
            isOneToOne: false
            referencedRelation: "course_recommendations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "course_recommendation_clicks_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      course_recommendations: {
        Row: {
          active: boolean
          affiliate_url: string
          created_at: string
          id: string
          price_tier: string
          provider: string
          skill_tag: string
          title: string
          updated_at: string
        }
        Insert: {
          active?: boolean
          affiliate_url: string
          created_at?: string
          id?: string
          price_tier: string
          provider: string
          skill_tag: string
          title: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          affiliate_url?: string
          created_at?: string
          id?: string
          price_tier?: string
          provider?: string
          skill_tag?: string
          title?: string
          updated_at?: string
        }
        Relationships: []
      }
      credit_gate_events: {
        Row: {
          created_at: string
          credits_available: number
          credits_required: number
          id: string
          outcome: Database["public"]["Enums"]["credit_gate_outcome"]
          reason: Database["public"]["Enums"]["credit_reason"]
          related_entity_id: string | null
          user_id: string
        }
        Insert: {
          created_at?: string
          credits_available: number
          credits_required: number
          id?: string
          outcome: Database["public"]["Enums"]["credit_gate_outcome"]
          reason: Database["public"]["Enums"]["credit_reason"]
          related_entity_id?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          credits_available?: number
          credits_required?: number
          id?: string
          outcome?: Database["public"]["Enums"]["credit_gate_outcome"]
          reason?: Database["public"]["Enums"]["credit_reason"]
          related_entity_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "credit_gate_events_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      credit_ledger: {
        Row: {
          balance_after: number
          created_at: string
          delta: number
          id: string
          reason: Database["public"]["Enums"]["credit_reason"]
          related_entity_id: string | null
          user_id: string | null
        }
        Insert: {
          balance_after: number
          created_at?: string
          delta: number
          id?: string
          reason: Database["public"]["Enums"]["credit_reason"]
          related_entity_id?: string | null
          user_id?: string | null
        }
        Update: {
          balance_after?: number
          created_at?: string
          delta?: number
          id?: string
          reason?: Database["public"]["Enums"]["credit_reason"]
          related_entity_id?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "credit_ledger_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      credit_packs: {
        Row: {
          credits: number
          id: string
          is_active: boolean
          name: string
          price_ngn: number
        }
        Insert: {
          credits: number
          id?: string
          is_active?: boolean
          name: string
          price_ngn: number
        }
        Update: {
          credits?: number
          id?: string
          is_active?: boolean
          name?: string
          price_ngn?: number
        }
        Relationships: []
      }
      data_export_files: {
        Row: {
          attempt_id: string
          attempt_started_at: string
          claimed_at: string | null
          created_at: string
          created_by_admin: string | null
          deleted_at: string | null
          expires_at: string | null
          id: string
          object_path: string | null
          status: string
          user_id: string
        }
        Insert: {
          attempt_id: string
          attempt_started_at?: string
          claimed_at?: string | null
          created_at?: string
          created_by_admin?: string | null
          deleted_at?: string | null
          expires_at?: string | null
          id?: string
          object_path?: string | null
          status?: string
          user_id: string
        }
        Update: {
          attempt_id?: string
          attempt_started_at?: string
          claimed_at?: string | null
          created_at?: string
          created_by_admin?: string | null
          deleted_at?: string | null
          expires_at?: string | null
          id?: string
          object_path?: string | null
          status?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "data_export_files_created_by_admin_fkey"
            columns: ["created_by_admin"]
            isOneToOne: false
            referencedRelation: "admin_users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "data_export_files_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      email_preferences: {
        Row: {
          auto_apply_digest_last_sent_at: string | null
          created_at: string
          digest_last_sent_at: string | null
          email_announcements: boolean
          email_promotions: boolean
          employer_resume_view: boolean
          job_match_digest: boolean
          new_applicant_notice: string
          proactive_match_alert: boolean
          push_application_viewed: boolean
          push_enabled: boolean
          push_match_alert: boolean
          push_new_applicant: boolean
          push_promotions: boolean
          scholarship_deadline_alert: boolean
          unsubscribe_token: string
          updated_at: string
          user_id: string
          win_back_email: boolean
          win_back_last_sent_at: string | null
        }
        Insert: {
          auto_apply_digest_last_sent_at?: string | null
          created_at?: string
          digest_last_sent_at?: string | null
          email_announcements?: boolean
          email_promotions?: boolean
          employer_resume_view?: boolean
          job_match_digest?: boolean
          new_applicant_notice?: string
          proactive_match_alert?: boolean
          push_application_viewed?: boolean
          push_enabled?: boolean
          push_match_alert?: boolean
          push_new_applicant?: boolean
          push_promotions?: boolean
          scholarship_deadline_alert?: boolean
          unsubscribe_token?: string
          updated_at?: string
          user_id: string
          win_back_email?: boolean
          win_back_last_sent_at?: string | null
        }
        Update: {
          auto_apply_digest_last_sent_at?: string | null
          created_at?: string
          digest_last_sent_at?: string | null
          email_announcements?: boolean
          email_promotions?: boolean
          employer_resume_view?: boolean
          job_match_digest?: boolean
          new_applicant_notice?: string
          proactive_match_alert?: boolean
          push_application_viewed?: boolean
          push_enabled?: boolean
          push_match_alert?: boolean
          push_new_applicant?: boolean
          push_promotions?: boolean
          scholarship_deadline_alert?: boolean
          unsubscribe_token?: string
          updated_at?: string
          user_id?: string
          win_back_email?: boolean
          win_back_last_sent_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "email_preferences_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      employer_applicant_notifications: {
        Row: {
          application_id: string
          created_at: string
          digested_at: string | null
          id: string
          instant_sent_at: string | null
          is_first: boolean
          job_posting_id: string
          organization_id: string
          suppressed_reason: string | null
        }
        Insert: {
          application_id: string
          created_at?: string
          digested_at?: string | null
          id?: string
          instant_sent_at?: string | null
          is_first?: boolean
          job_posting_id: string
          organization_id: string
          suppressed_reason?: string | null
        }
        Update: {
          application_id?: string
          created_at?: string
          digested_at?: string | null
          id?: string
          instant_sent_at?: string | null
          is_first?: boolean
          job_posting_id?: string
          organization_id?: string
          suppressed_reason?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "employer_applicant_notifications_application_id_fkey"
            columns: ["application_id"]
            isOneToOne: true
            referencedRelation: "applications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employer_applicant_notifications_job_posting_id_fkey"
            columns: ["job_posting_id"]
            isOneToOne: false
            referencedRelation: "job_postings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employer_applicant_notifications_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      employer_applicant_status: {
        Row: {
          application_id: string
          first_viewed_at: string | null
          status: Database["public"]["Enums"]["applicant_review_status"]
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          application_id: string
          first_viewed_at?: string | null
          status?: Database["public"]["Enums"]["applicant_review_status"]
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          application_id?: string
          first_viewed_at?: string | null
          status?: Database["public"]["Enums"]["applicant_review_status"]
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "employer_applicant_status_application_id_fkey"
            columns: ["application_id"]
            isOneToOne: true
            referencedRelation: "applications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employer_applicant_status_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      farah_messages: {
        Row: {
          content: string
          context: Json
          created_at: string
          id: string
          role: Database["public"]["Enums"]["farah_message_role"]
          user_id: string
        }
        Insert: {
          content: string
          context?: Json
          created_at?: string
          id?: string
          role: Database["public"]["Enums"]["farah_message_role"]
          user_id: string
        }
        Update: {
          content?: string
          context?: Json
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["farah_message_role"]
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "farah_messages_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      farah_session_events: {
        Row: {
          created_at: string
          entry_point: string
          event_type: string
          id: string
          session_id: string
          user_id: string
        }
        Insert: {
          created_at?: string
          entry_point: string
          event_type: string
          id?: string
          session_id: string
          user_id: string
        }
        Update: {
          created_at?: string
          entry_point?: string
          event_type?: string
          id?: string
          session_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "farah_session_events_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      feature_flags: {
        Row: {
          enabled: boolean
          key: string
          label: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          enabled?: boolean
          key: string
          label: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          enabled?: boolean
          key?: string
          label?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "feature_flags_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      feedback: {
        Row: {
          category: Database["public"]["Enums"]["feedback_category"]
          created_at: string
          id: string
          message: string
          page_path: string | null
          status: Database["public"]["Enums"]["feedback_status"]
          triage_note: string | null
          triaged_at: string | null
          triaged_by: string | null
          user_id: string
        }
        Insert: {
          category: Database["public"]["Enums"]["feedback_category"]
          created_at?: string
          id?: string
          message: string
          page_path?: string | null
          status?: Database["public"]["Enums"]["feedback_status"]
          triage_note?: string | null
          triaged_at?: string | null
          triaged_by?: string | null
          user_id: string
        }
        Update: {
          category?: Database["public"]["Enums"]["feedback_category"]
          created_at?: string
          id?: string
          message?: string
          page_path?: string | null
          status?: Database["public"]["Enums"]["feedback_status"]
          triage_note?: string | null
          triaged_at?: string | null
          triaged_by?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "feedback_triaged_by_fkey"
            columns: ["triaged_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "feedback_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      feedback_card_responses: {
        Row: {
          comment: string | null
          created_at: string
          device_class: string
          id: string
          plan: string
          rating: number
          role: string
          route: string
          user_id: string
        }
        Insert: {
          comment?: string | null
          created_at?: string
          device_class: string
          id?: string
          plan: string
          rating: number
          role: string
          route: string
          user_id: string
        }
        Update: {
          comment?: string | null
          created_at?: string
          device_class?: string
          id?: string
          plan?: string
          rating?: number
          role?: string
          route?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "feedback_card_responses_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      interview_bookings: {
        Row: {
          application_id: string
          booked_at: string
          cancel_reason: string | null
          cancellation_email_sent_at: string | null
          cancelled_at: string | null
          duration_minutes: number
          id: string
          job_posting_id: string
          offer_id: string
          organization_id: string
          reminder_sent_at: string | null
          slot_id: string
          starts_at: string
          status: string
        }
        Insert: {
          application_id: string
          booked_at?: string
          cancel_reason?: string | null
          cancellation_email_sent_at?: string | null
          cancelled_at?: string | null
          duration_minutes: number
          id?: string
          job_posting_id: string
          offer_id: string
          organization_id: string
          reminder_sent_at?: string | null
          slot_id: string
          starts_at: string
          status?: string
        }
        Update: {
          application_id?: string
          booked_at?: string
          cancel_reason?: string | null
          cancellation_email_sent_at?: string | null
          cancelled_at?: string | null
          duration_minutes?: number
          id?: string
          job_posting_id?: string
          offer_id?: string
          organization_id?: string
          reminder_sent_at?: string | null
          slot_id?: string
          starts_at?: string
          status?: string
        }
        Relationships: []
      }
      interview_offers: {
        Row: {
          application_id: string
          created_at: string
          created_by: string | null
          id: string
          job_posting_id: string
          kind: string
          message_id: string | null
          note: string | null
          organization_id: string
          status: string
        }
        Insert: {
          application_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          job_posting_id: string
          kind: string
          message_id?: string | null
          note?: string | null
          organization_id: string
          status?: string
        }
        Update: {
          application_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          job_posting_id?: string
          kind?: string
          message_id?: string | null
          note?: string | null
          organization_id?: string
          status?: string
        }
        Relationships: []
      }
      interview_slots: {
        Row: {
          duration_minutes: number
          id: string
          offer_id: string
          starts_at: string
        }
        Insert: {
          duration_minutes: number
          id?: string
          offer_id: string
          starts_at: string
        }
        Update: {
          duration_minutes?: number
          id?: string
          offer_id?: string
          starts_at?: string
        }
        Relationships: []
      }
      job_expiry_reminders: {
        Row: {
          closes_at: string
          created_at: string
          id: string
          job_posting_id: string
          sent_at: string | null
          token_hash: string
          used_at: string | null
        }
        Insert: {
          closes_at: string
          created_at?: string
          id?: string
          job_posting_id: string
          sent_at?: string | null
          token_hash: string
          used_at?: string | null
        }
        Update: {
          closes_at?: string
          created_at?: string
          id?: string
          job_posting_id?: string
          sent_at?: string | null
          token_hash?: string
          used_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "job_expiry_reminders_job_posting_id_fkey"
            columns: ["job_posting_id"]
            isOneToOne: false
            referencedRelation: "job_postings"
            referencedColumns: ["id"]
          },
        ]
      }
      job_posting_apply_email_events: {
        Row: {
          actor_user_id: string | null
          created_at: string
          id: string
          job_posting_id: string
          new_address: string | null
          old_address: string | null
          organization_id: string
        }
        Insert: {
          actor_user_id?: string | null
          created_at?: string
          id?: string
          job_posting_id: string
          new_address?: string | null
          old_address?: string | null
          organization_id: string
        }
        Update: {
          actor_user_id?: string | null
          created_at?: string
          id?: string
          job_posting_id?: string
          new_address?: string | null
          old_address?: string | null
          organization_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "job_posting_apply_email_events_actor_user_id_fkey"
            columns: ["actor_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_posting_apply_email_events_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      job_posting_apply_link_events: {
        Row: {
          actor_user_id: string | null
          ats_confirmed: boolean
          created_at: string
          id: string
          job_posting_id: string
          new_kind: string | null
          new_url: string | null
          old_kind: string | null
          old_url: string | null
          organization_id: string
          replaced_by_email: boolean
          replaced_email: string | null
        }
        Insert: {
          actor_user_id?: string | null
          ats_confirmed?: boolean
          created_at?: string
          id?: string
          job_posting_id: string
          new_kind?: string | null
          new_url?: string | null
          old_kind?: string | null
          old_url?: string | null
          organization_id: string
          replaced_by_email?: boolean
          replaced_email?: string | null
        }
        Update: {
          actor_user_id?: string | null
          ats_confirmed?: boolean
          created_at?: string
          id?: string
          job_posting_id?: string
          new_kind?: string | null
          new_url?: string | null
          old_kind?: string | null
          old_url?: string | null
          organization_id?: string
          replaced_by_email?: boolean
          replaced_email?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "job_posting_apply_link_events_actor_user_id_fkey"
            columns: ["actor_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_posting_apply_link_events_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      job_posting_assessment_files: {
        Row: {
          byte_size: number
          created_at: string
          file_path: string
          id: string
          job_posting_assessment_id: string
          organization_id: string
          original_filename: string
        }
        Insert: {
          byte_size: number
          created_at?: string
          file_path: string
          id?: string
          job_posting_assessment_id: string
          organization_id: string
          original_filename: string
        }
        Update: {
          byte_size?: number
          created_at?: string
          file_path?: string
          id?: string
          job_posting_assessment_id?: string
          organization_id?: string
          original_filename?: string
        }
        Relationships: [
          {
            foreignKeyName: "job_posting_assessment_files_assessment_id_fkey"
            columns: ["job_posting_assessment_id"]
            isOneToOne: false
            referencedRelation: "job_posting_assessments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_posting_assessment_files_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      job_posting_assessments: {
        Row: {
          created_at: string
          created_by: string | null
          exercise_link: string | null
          id: string
          instructions: string | null
          job_posting_id: string
          organization_id: string
          required: boolean
          title: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          exercise_link?: string | null
          id?: string
          instructions?: string | null
          job_posting_id: string
          organization_id: string
          required?: boolean
          title: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          exercise_link?: string | null
          id?: string
          instructions?: string | null
          job_posting_id?: string
          organization_id?: string
          required?: boolean
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "job_posting_assessments_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_posting_assessments_job_posting_id_fkey"
            columns: ["job_posting_id"]
            isOneToOne: true
            referencedRelation: "job_postings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_posting_assessments_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      job_posting_lifecycle_runs: {
        Row: {
          counts: Json
          finished_at: string | null
          id: string
          mode: string
          note: string | null
          started_at: string
          wave: string
        }
        Insert: {
          counts?: Json
          finished_at?: string | null
          id?: string
          mode: string
          note?: string | null
          started_at?: string
          wave: string
        }
        Update: {
          counts?: Json
          finished_at?: string | null
          id?: string
          mode?: string
          note?: string | null
          started_at?: string
          wave?: string
        }
        Relationships: []
      }
      job_posting_reports: {
        Row: {
          created_at: string
          details: string | null
          id: string
          job_posting_id: string
          reason: Database["public"]["Enums"]["job_report_reason"]
          reporter_id: string
        }
        Insert: {
          created_at?: string
          details?: string | null
          id?: string
          job_posting_id: string
          reason: Database["public"]["Enums"]["job_report_reason"]
          reporter_id: string
        }
        Update: {
          created_at?: string
          details?: string | null
          id?: string
          job_posting_id?: string
          reason?: Database["public"]["Enums"]["job_report_reason"]
          reporter_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "job_posting_reports_job_posting_id_fkey"
            columns: ["job_posting_id"]
            isOneToOne: false
            referencedRelation: "job_postings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_posting_reports_reporter_id_fkey"
            columns: ["reporter_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      job_posting_screening_questions: {
        Row: {
          created_at: string
          expected_yes_no: boolean | null
          id: string
          job_posting_id: string
          min_value: number | null
          question_text: string
          question_type: string
          required: boolean
          screening_mode: string
          sort_order: number
        }
        Insert: {
          created_at?: string
          expected_yes_no?: boolean | null
          id?: string
          job_posting_id: string
          min_value?: number | null
          question_text: string
          question_type: string
          required?: boolean
          screening_mode?: string
          sort_order?: number
        }
        Update: {
          created_at?: string
          expected_yes_no?: boolean | null
          id?: string
          job_posting_id?: string
          min_value?: number | null
          question_text?: string
          question_type?: string
          required?: boolean
          screening_mode?: string
          sort_order?: number
        }
        Relationships: [
          {
            foreignKeyName: "job_posting_screening_questions_job_posting_id_fkey"
            columns: ["job_posting_id"]
            isOneToOne: false
            referencedRelation: "job_postings"
            referencedColumns: ["id"]
          },
        ]
      }
      job_posting_tombstones: {
        Row: {
          closed_at: string | null
          company_name: string
          dedup_fingerprint: string | null
          deleted_at: string
          external_source: string | null
          job_id: string
          row_snapshot: Json
          run_id: string | null
          title: string
        }
        Insert: {
          closed_at?: string | null
          company_name: string
          dedup_fingerprint?: string | null
          deleted_at?: string
          external_source?: string | null
          job_id: string
          row_snapshot: Json
          run_id?: string | null
          title: string
        }
        Update: {
          closed_at?: string | null
          company_name?: string
          dedup_fingerprint?: string | null
          deleted_at?: string
          external_source?: string | null
          job_id?: string
          row_snapshot?: Json
          run_id?: string | null
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "job_posting_tombstones_run_id_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "job_posting_lifecycle_runs"
            referencedColumns: ["id"]
          },
        ]
      }
      job_postings: {
        Row: {
          admin_review_decision: string | null
          admin_review_note: string | null
          admin_review_requested_at: string | null
          admin_reviewed_at: string | null
          admin_reviewed_by: string | null
          apply_email: string | null
          apply_link: string | null
          apply_link_host: string | null
          apply_link_kind: string | null
          banner_path: string | null
          claimed_at: string | null
          claimed_by_organization_id: string | null
          closed_at: string | null
          closing_date_source: string | null
          company_logo_url: string | null
          company_name: string
          created_at: string
          dedup_fingerprint: string
          description: string
          description_preview: string
          employer_closed_at: string | null
          employment_type: Database["public"]["Enums"]["employment_type"] | null
          expires_at: string | null
          expires_at_source: string | null
          external_source: string | null
          external_url: string | null
          id: string
          import_feed_id: string | null
          import_key: string | null
          last_checked_at: string
          llm_enrichment_attempted_at: string | null
          location: string | null
          organization_id: string | null
          posted_at: string
          removal_reason: string | null
          removed_at: string | null
          removed_by: string | null
          salary_currency: string | null
          salary_max: number | null
          salary_min: number | null
          salary_unit: Database["public"]["Enums"]["salary_unit"] | null
          score_inputs_changed_at: string
          search_vector: unknown
          seniority: Database["public"]["Enums"]["seniority_level"] | null
          source_type: Database["public"]["Enums"]["job_source_type"]
          status: Database["public"]["Enums"]["job_status"]
          structured_jd: Json
          superseded_at: string | null
          superseded_by: string | null
          title: string
          unlisted_at: string | null
          work_type: Database["public"]["Enums"]["work_type"] | null
          years_experience_min: number | null
        }
        Insert: {
          admin_review_decision?: string | null
          admin_review_note?: string | null
          admin_review_requested_at?: string | null
          admin_reviewed_at?: string | null
          admin_reviewed_by?: string | null
          apply_email?: string | null
          apply_link?: string | null
          apply_link_host?: string | null
          apply_link_kind?: string | null
          banner_path?: string | null
          claimed_at?: string | null
          claimed_by_organization_id?: string | null
          closed_at?: string | null
          closing_date_source?: string | null
          company_logo_url?: string | null
          company_name: string
          created_at?: string
          dedup_fingerprint: string
          description: string
          description_preview?: string
          employer_closed_at?: string | null
          employment_type?:
            | Database["public"]["Enums"]["employment_type"]
            | null
          expires_at?: string | null
          expires_at_source?: string | null
          external_source?: string | null
          external_url?: string | null
          id?: string
          import_feed_id?: string | null
          import_key?: string | null
          last_checked_at?: string
          llm_enrichment_attempted_at?: string | null
          location?: string | null
          organization_id?: string | null
          posted_at?: string
          removal_reason?: string | null
          removed_at?: string | null
          removed_by?: string | null
          salary_currency?: string | null
          salary_max?: number | null
          salary_min?: number | null
          salary_unit?: Database["public"]["Enums"]["salary_unit"] | null
          score_inputs_changed_at?: string
          search_vector?: unknown
          seniority?: Database["public"]["Enums"]["seniority_level"] | null
          source_type: Database["public"]["Enums"]["job_source_type"]
          status?: Database["public"]["Enums"]["job_status"]
          structured_jd?: Json
          superseded_at?: string | null
          superseded_by?: string | null
          title: string
          unlisted_at?: string | null
          work_type?: Database["public"]["Enums"]["work_type"] | null
          years_experience_min?: number | null
        }
        Update: {
          admin_review_decision?: string | null
          admin_review_note?: string | null
          admin_review_requested_at?: string | null
          admin_reviewed_at?: string | null
          admin_reviewed_by?: string | null
          apply_email?: string | null
          apply_link?: string | null
          apply_link_host?: string | null
          apply_link_kind?: string | null
          banner_path?: string | null
          claimed_at?: string | null
          claimed_by_organization_id?: string | null
          closed_at?: string | null
          closing_date_source?: string | null
          company_logo_url?: string | null
          company_name?: string
          created_at?: string
          dedup_fingerprint?: string
          description?: string
          description_preview?: string
          employer_closed_at?: string | null
          employment_type?:
            | Database["public"]["Enums"]["employment_type"]
            | null
          expires_at?: string | null
          expires_at_source?: string | null
          external_source?: string | null
          external_url?: string | null
          id?: string
          import_feed_id?: string | null
          import_key?: string | null
          last_checked_at?: string
          llm_enrichment_attempted_at?: string | null
          location?: string | null
          organization_id?: string | null
          posted_at?: string
          removal_reason?: string | null
          removed_at?: string | null
          removed_by?: string | null
          salary_currency?: string | null
          salary_max?: number | null
          salary_min?: number | null
          salary_unit?: Database["public"]["Enums"]["salary_unit"] | null
          score_inputs_changed_at?: string
          search_vector?: unknown
          seniority?: Database["public"]["Enums"]["seniority_level"] | null
          source_type?: Database["public"]["Enums"]["job_source_type"]
          status?: Database["public"]["Enums"]["job_status"]
          structured_jd?: Json
          superseded_at?: string | null
          superseded_by?: string | null
          title?: string
          unlisted_at?: string | null
          work_type?: Database["public"]["Enums"]["work_type"] | null
          years_experience_min?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "job_postings_admin_reviewed_by_fkey"
            columns: ["admin_reviewed_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_postings_claimed_by_organization_id_fkey"
            columns: ["claimed_by_organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_postings_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_postings_removed_by_fkey"
            columns: ["removed_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_postings_superseded_by_fkey"
            columns: ["superseded_by"]
            isOneToOne: false
            referencedRelation: "job_postings"
            referencedColumns: ["id"]
          },
        ]
      }
      job_tailoring_requests: {
        Row: {
          created_at: string
          credits_spent: number
          gap_analysis: Json
          id: string
          is_free_trial: boolean
          source_jd_text: string
          source_job_posting_id: string | null
          tailored_cover_letter_id: string | null
          tailored_resume_id: string | null
          user_id: string
        }
        Insert: {
          created_at?: string
          credits_spent?: number
          gap_analysis?: Json
          id?: string
          is_free_trial?: boolean
          source_jd_text: string
          source_job_posting_id?: string | null
          tailored_cover_letter_id?: string | null
          tailored_resume_id?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          credits_spent?: number
          gap_analysis?: Json
          id?: string
          is_free_trial?: boolean
          source_jd_text?: string
          source_job_posting_id?: string | null
          tailored_cover_letter_id?: string | null
          tailored_resume_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "job_tailoring_requests_source_job_posting_id_fkey"
            columns: ["source_job_posting_id"]
            isOneToOne: false
            referencedRelation: "job_postings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_tailoring_requests_tailored_cover_letter_id_fkey"
            columns: ["tailored_cover_letter_id"]
            isOneToOne: false
            referencedRelation: "resumes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_tailoring_requests_tailored_resume_id_fkey"
            columns: ["tailored_resume_id"]
            isOneToOne: false
            referencedRelation: "resumes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_tailoring_requests_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      match_score_coverage: {
        Row: {
          resume_id: string
          resume_stamp: string
          scored_through: string
          scoring_version: number
          updated_at: string
          user_id: string
        }
        Insert: {
          resume_id: string
          resume_stamp: string
          scored_through: string
          scoring_version: number
          updated_at?: string
          user_id: string
        }
        Update: {
          resume_id?: string
          resume_stamp?: string
          scored_through?: string
          scoring_version?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "match_score_coverage_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      match_scores: {
        Row: {
          computed_at: string
          explanation: Json
          id: string
          job_posting_id: string
          score: number
          tier: string
          user_id: string
        }
        Insert: {
          computed_at?: string
          explanation?: Json
          id?: string
          job_posting_id: string
          score: number
          tier: string
          user_id: string
        }
        Update: {
          computed_at?: string
          explanation?: Json
          id?: string
          job_posting_id?: string
          score?: number
          tier?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "match_scores_job_posting_id_fkey"
            columns: ["job_posting_id"]
            isOneToOne: false
            referencedRelation: "job_postings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "match_scores_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      mentor_availability_slots: {
        Row: {
          created_at: string
          end_at: string
          id: string
          is_booked: boolean
          mentor_id: string
          start_at: string
        }
        Insert: {
          created_at?: string
          end_at: string
          id?: string
          is_booked?: boolean
          mentor_id: string
          start_at: string
        }
        Update: {
          created_at?: string
          end_at?: string
          id?: string
          is_booked?: boolean
          mentor_id?: string
          start_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "mentor_availability_slots_mentor_id_fkey"
            columns: ["mentor_id"]
            isOneToOne: false
            referencedRelation: "mentor_profiles"
            referencedColumns: ["user_id"]
          },
        ]
      }
      mentor_payouts: {
        Row: {
          amount_ngn: number
          attempt_count: number
          created_at: string
          eligible_at: string
          failure_reason: string | null
          id: string
          last_attempted_at: string | null
          mentor_id: string
          paid_at: string | null
          paystack_transfer_code: string | null
          pending_transfer_reference: string | null
          session_id: string
          status: string
          updated_at: string
        }
        Insert: {
          amount_ngn: number
          attempt_count?: number
          created_at?: string
          eligible_at: string
          failure_reason?: string | null
          id?: string
          last_attempted_at?: string | null
          mentor_id: string
          paid_at?: string | null
          paystack_transfer_code?: string | null
          pending_transfer_reference?: string | null
          session_id: string
          status?: string
          updated_at?: string
        }
        Update: {
          amount_ngn?: number
          attempt_count?: number
          created_at?: string
          eligible_at?: string
          failure_reason?: string | null
          id?: string
          last_attempted_at?: string | null
          mentor_id?: string
          paid_at?: string | null
          paystack_transfer_code?: string | null
          pending_transfer_reference?: string | null
          session_id?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "mentor_payouts_mentor_id_fkey"
            columns: ["mentor_id"]
            isOneToOne: false
            referencedRelation: "mentor_profiles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "mentor_payouts_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: true
            referencedRelation: "mentorship_sessions"
            referencedColumns: ["id"]
          },
        ]
      }
      mentor_profiles: {
        Row: {
          applied_at: string
          base_price_ngn: number | null
          bio: string | null
          display_name: string | null
          expertise_industries: string[]
          expertise_roles: string[]
          expertise_seniority: Database["public"]["Enums"]["seniority_level"][]
          payout_account_name: string | null
          payout_account_number: string | null
          payout_bank_code: string | null
          payout_bank_verified_at: string | null
          payout_recipient_code: string | null
          review_note: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          reviews_verifications: boolean
          self_paused: boolean
          status: string
          user_id: string
          years_experience: number | null
        }
        Insert: {
          applied_at?: string
          base_price_ngn?: number | null
          bio?: string | null
          display_name?: string | null
          expertise_industries?: string[]
          expertise_roles?: string[]
          expertise_seniority?: Database["public"]["Enums"]["seniority_level"][]
          payout_account_name?: string | null
          payout_account_number?: string | null
          payout_bank_code?: string | null
          payout_bank_verified_at?: string | null
          payout_recipient_code?: string | null
          review_note?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          reviews_verifications?: boolean
          self_paused?: boolean
          status?: string
          user_id: string
          years_experience?: number | null
        }
        Update: {
          applied_at?: string
          base_price_ngn?: number | null
          bio?: string | null
          display_name?: string | null
          expertise_industries?: string[]
          expertise_roles?: string[]
          expertise_seniority?: Database["public"]["Enums"]["seniority_level"][]
          payout_account_name?: string | null
          payout_account_number?: string | null
          payout_bank_code?: string | null
          payout_bank_verified_at?: string | null
          payout_recipient_code?: string | null
          review_note?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          reviews_verifications?: boolean
          self_paused?: boolean
          status?: string
          user_id?: string
          years_experience?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "mentor_profiles_reviewed_by_fkey"
            columns: ["reviewed_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "mentor_profiles_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      mentorship_reviews: {
        Row: {
          created_at: string
          id: string
          mentor_id: string
          rating: number
          review_text: string | null
          reviewer_id: string | null
          session_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          mentor_id: string
          rating: number
          review_text?: string | null
          reviewer_id?: string | null
          session_id: string
        }
        Update: {
          created_at?: string
          id?: string
          mentor_id?: string
          rating?: number
          review_text?: string | null
          reviewer_id?: string | null
          session_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "mentorship_reviews_mentor_id_fkey"
            columns: ["mentor_id"]
            isOneToOne: false
            referencedRelation: "mentor_profiles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "mentorship_reviews_reviewer_id_fkey"
            columns: ["reviewer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "mentorship_reviews_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: true
            referencedRelation: "mentorship_sessions"
            referencedColumns: ["id"]
          },
        ]
      }
      mentorship_sessions: {
        Row: {
          availability_slot_id: string
          created_at: string
          id: string
          meeting_link: string | null
          mentee_id: string | null
          mentee_notes: string | null
          mentor_confirmed_at: string | null
          mentor_id: string
          mentor_notes: string | null
          mentor_payout_ngn: number
          platform_commission_ngn: number
          price_ngn: number
          reminder_sent_at: string | null
          scheduled_end: string
          scheduled_start: string
          session_type: string
          status: string
          updated_at: string
        }
        Insert: {
          availability_slot_id: string
          created_at?: string
          id?: string
          meeting_link?: string | null
          mentee_id?: string | null
          mentee_notes?: string | null
          mentor_confirmed_at?: string | null
          mentor_id: string
          mentor_notes?: string | null
          mentor_payout_ngn?: number
          platform_commission_ngn?: number
          price_ngn?: number
          reminder_sent_at?: string | null
          scheduled_end: string
          scheduled_start: string
          session_type: string
          status?: string
          updated_at?: string
        }
        Update: {
          availability_slot_id?: string
          created_at?: string
          id?: string
          meeting_link?: string | null
          mentee_id?: string | null
          mentee_notes?: string | null
          mentor_confirmed_at?: string | null
          mentor_id?: string
          mentor_notes?: string | null
          mentor_payout_ngn?: number
          platform_commission_ngn?: number
          price_ngn?: number
          reminder_sent_at?: string | null
          scheduled_end?: string
          scheduled_start?: string
          session_type?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "mentorship_sessions_availability_slot_id_fkey"
            columns: ["availability_slot_id"]
            isOneToOne: false
            referencedRelation: "mentor_availability_slots"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "mentorship_sessions_mentee_id_fkey"
            columns: ["mentee_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "mentorship_sessions_mentor_id_fkey"
            columns: ["mentor_id"]
            isOneToOne: false
            referencedRelation: "mentor_profiles"
            referencedColumns: ["user_id"]
          },
        ]
      }
      notification_deliveries: {
        Row: {
          channel: string
          claimed_at: string
          device_id: string | null
          id: string
          kind: string
          released_at: string | null
          sent_at: string | null
          subject_id: string
          user_id: string
        }
        Insert: {
          channel: string
          claimed_at?: string
          device_id?: string | null
          id?: string
          kind: string
          released_at?: string | null
          sent_at?: string | null
          subject_id: string
          user_id: string
        }
        Update: {
          channel?: string
          claimed_at?: string
          device_id?: string | null
          id?: string
          kind?: string
          released_at?: string | null
          sent_at?: string | null
          subject_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "notification_deliveries_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "push_subscriptions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "notification_deliveries_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      notification_setting_changes: {
        Row: {
          actor_admin_id: string | null
          actor_email: string | null
          at: string
          id: string
          key: string
          new_value: number
          old_value: number | null
        }
        Insert: {
          actor_admin_id?: string | null
          actor_email?: string | null
          at?: string
          id?: string
          key: string
          new_value: number
          old_value?: number | null
        }
        Update: {
          actor_admin_id?: string | null
          actor_email?: string | null
          at?: string
          id?: string
          key?: string
          new_value?: number
          old_value?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "notification_setting_changes_key_fkey"
            columns: ["key"]
            isOneToOne: false
            referencedRelation: "notification_settings"
            referencedColumns: ["key"]
          },
        ]
      }
      notification_settings: {
        Row: {
          int_value: number
          key: string
          updated_at: string
          updated_by_email: string | null
        }
        Insert: {
          int_value: number
          key: string
          updated_at?: string
          updated_by_email?: string | null
        }
        Update: {
          int_value?: number
          key?: string
          updated_at?: string
          updated_by_email?: string | null
        }
        Relationships: []
      }
      one_tap_moments: {
        Row: {
          created_at: string
          id: string
          moment_type: string
          page: string
          reason: string | null
          user_agent: string | null
        }
        Insert: {
          created_at?: string
          id?: string
          moment_type: string
          page: string
          reason?: string | null
          user_agent?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          moment_type?: string
          page?: string
          reason?: string | null
          user_agent?: string | null
        }
        Relationships: []
      }
      organization_members: {
        Row: {
          created_at: string
          organization_id: string
          role: Database["public"]["Enums"]["org_member_role"]
          user_id: string
        }
        Insert: {
          created_at?: string
          organization_id: string
          role?: Database["public"]["Enums"]["org_member_role"]
          user_id: string
        }
        Update: {
          created_at?: string
          organization_id?: string
          role?: Database["public"]["Enums"]["org_member_role"]
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "organization_members_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "organization_members_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      organization_premium: {
        Row: {
          organization_id: string
          premium_until: string
          updated_at: string
        }
        Insert: {
          organization_id: string
          premium_until: string
          updated_at?: string
        }
        Update: {
          organization_id?: string
          premium_until?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "organization_premium_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: true
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      organizations: {
        Row: {
          cac_business_name: string | null
          cac_confirmed_at: string | null
          cac_confirmed_by: string | null
          cac_number: string | null
          claim_review_dismissed_at: string | null
          created_at: string
          created_by: string
          description: string | null
          domain: string | null
          id: string
          logo_url: string | null
          name: string
          updated_at: string
          verification_reminder_48h_sent_at: string | null
          verification_reminder_7d_sent_at: string | null
          verified: boolean
        }
        Insert: {
          cac_business_name?: string | null
          cac_confirmed_at?: string | null
          cac_confirmed_by?: string | null
          cac_number?: string | null
          claim_review_dismissed_at?: string | null
          created_at?: string
          created_by: string
          description?: string | null
          domain?: string | null
          id?: string
          logo_url?: string | null
          name: string
          updated_at?: string
          verification_reminder_48h_sent_at?: string | null
          verification_reminder_7d_sent_at?: string | null
          verified?: boolean
        }
        Update: {
          cac_business_name?: string | null
          cac_confirmed_at?: string | null
          cac_confirmed_by?: string | null
          cac_number?: string | null
          claim_review_dismissed_at?: string | null
          created_at?: string
          created_by?: string
          description?: string | null
          domain?: string | null
          id?: string
          logo_url?: string | null
          name?: string
          updated_at?: string
          verification_reminder_48h_sent_at?: string | null
          verification_reminder_7d_sent_at?: string | null
          verified?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "organizations_cac_confirmed_by_fkey"
            columns: ["cac_confirmed_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "organizations_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      passes: {
        Row: {
          duration_days: number
          id: string
          is_active: boolean
          name: string
          price_ngn: number
        }
        Insert: {
          duration_days: number
          id?: string
          is_active?: boolean
          name: string
          price_ngn: number
        }
        Update: {
          duration_days?: number
          id?: string
          is_active?: boolean
          name?: string
          price_ngn?: number
        }
        Relationships: []
      }
      payment_transactions: {
        Row: {
          amount: number
          authorization_code: string | null
          channel: string | null
          created_at: string
          currency: string
          id: string
          organization_id: string | null
          paystack_reference: string | null
          product_id: string | null
          product_type: Database["public"]["Enums"]["payment_product_type"]
          rail: string
          reconcile_attempts: number
          reconcile_checked_at: string | null
          reconcile_result: string | null
          renewal_for_pass_id: string | null
          status: Database["public"]["Enums"]["payment_status"]
          user_id: string | null
        }
        Insert: {
          amount: number
          authorization_code?: string | null
          channel?: string | null
          created_at?: string
          currency?: string
          id?: string
          organization_id?: string | null
          paystack_reference?: string | null
          product_id?: string | null
          product_type: Database["public"]["Enums"]["payment_product_type"]
          rail?: string
          reconcile_attempts?: number
          reconcile_checked_at?: string | null
          reconcile_result?: string | null
          renewal_for_pass_id?: string | null
          status?: Database["public"]["Enums"]["payment_status"]
          user_id?: string | null
        }
        Update: {
          amount?: number
          authorization_code?: string | null
          channel?: string | null
          created_at?: string
          currency?: string
          id?: string
          organization_id?: string | null
          paystack_reference?: string | null
          product_id?: string | null
          product_type?: Database["public"]["Enums"]["payment_product_type"]
          rail?: string
          reconcile_attempts?: number
          reconcile_checked_at?: string | null
          reconcile_result?: string | null
          renewal_for_pass_id?: string | null
          status?: Database["public"]["Enums"]["payment_status"]
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "payment_transactions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_transactions_renewal_for_pass_id_fkey"
            columns: ["renewal_for_pass_id"]
            isOneToOne: false
            referencedRelation: "user_passes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_transactions_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      proactive_match_alerts: {
        Row: {
          job_posting_id: string
          score: number
          sent_at: string
          user_id: string
        }
        Insert: {
          job_posting_id: string
          score: number
          sent_at?: string
          user_id: string
        }
        Update: {
          job_posting_id?: string
          score?: number
          sent_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "proactive_match_alerts_job_posting_id_fkey"
            columns: ["job_posting_id"]
            isOneToOne: false
            referencedRelation: "job_postings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "proactive_match_alerts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          country: string | null
          created_at: string
          credits_balance: number
          deletion_requested_at: string | null
          email: string
          farah_hint_dismissed_at: string | null
          first_name: string | null
          free_trial_cover_letter_used: boolean
          free_trial_tailoring_used: boolean
          id: string
          last_active_at: string | null
          last_name: string | null
          locale: string
          market_segment: Database["public"]["Enums"]["market_segment"]
          onboarding_skipped_at: string | null
          referral_code: string
          referral_leaderboard_display_name: string | null
          referral_leaderboard_opt_in: boolean
          referred_by: string | null
          resume_skills_notice_dismissed_at: string | null
          talent_available_for_hire: boolean
          talent_boosted_until: string | null
          talent_directory_opt_in: boolean
          talent_earliest_start_date: string | null
          talent_remote_ready: boolean
          talent_verification_score: number | null
          talent_verification_status: string
          talent_verified_at: string | null
          updated_at: string
        }
        Insert: {
          country?: string | null
          created_at?: string
          credits_balance?: number
          deletion_requested_at?: string | null
          email: string
          farah_hint_dismissed_at?: string | null
          first_name?: string | null
          free_trial_cover_letter_used?: boolean
          free_trial_tailoring_used?: boolean
          id: string
          last_active_at?: string | null
          last_name?: string | null
          locale?: string
          market_segment?: Database["public"]["Enums"]["market_segment"]
          onboarding_skipped_at?: string | null
          referral_code: string
          referral_leaderboard_display_name?: string | null
          referral_leaderboard_opt_in?: boolean
          referred_by?: string | null
          resume_skills_notice_dismissed_at?: string | null
          talent_available_for_hire?: boolean
          talent_boosted_until?: string | null
          talent_directory_opt_in?: boolean
          talent_earliest_start_date?: string | null
          talent_remote_ready?: boolean
          talent_verification_score?: number | null
          talent_verification_status?: string
          talent_verified_at?: string | null
          updated_at?: string
        }
        Update: {
          country?: string | null
          created_at?: string
          credits_balance?: number
          deletion_requested_at?: string | null
          email?: string
          farah_hint_dismissed_at?: string | null
          first_name?: string | null
          free_trial_cover_letter_used?: boolean
          free_trial_tailoring_used?: boolean
          id?: string
          last_active_at?: string | null
          last_name?: string | null
          locale?: string
          market_segment?: Database["public"]["Enums"]["market_segment"]
          onboarding_skipped_at?: string | null
          referral_code?: string
          referral_leaderboard_display_name?: string | null
          referral_leaderboard_opt_in?: boolean
          referred_by?: string | null
          resume_skills_notice_dismissed_at?: string | null
          talent_available_for_hire?: boolean
          talent_boosted_until?: string | null
          talent_directory_opt_in?: boolean
          talent_earliest_start_date?: string | null
          talent_remote_ready?: boolean
          talent_verification_score?: number | null
          talent_verification_status?: string
          talent_verified_at?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "profiles_referred_by_fkey"
            columns: ["referred_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      push_subscriptions: {
        Row: {
          auth: string
          created_at: string
          endpoint: string
          id: string
          last_seen_at: string
          p256dh: string
          revoke_reason: string | null
          revoked_at: string | null
          timezone: string
          ua_short: string
          user_id: string
        }
        Insert: {
          auth: string
          created_at?: string
          endpoint: string
          id?: string
          last_seen_at?: string
          p256dh: string
          revoke_reason?: string | null
          revoked_at?: string | null
          timezone?: string
          ua_short: string
          user_id: string
        }
        Update: {
          auth?: string
          created_at?: string
          endpoint?: string
          id?: string
          last_seen_at?: string
          p256dh?: string
          revoke_reason?: string | null
          revoked_at?: string | null
          timezone?: string
          ua_short?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "push_subscriptions_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      referral_reward_events: {
        Row: {
          created_at: string
          credits_granted: number
          id: string
          notified_at: string | null
          reason: Database["public"]["Enums"]["credit_reason"]
          referral_id: string
          referred_user_id: string | null
          referrer_id: string | null
        }
        Insert: {
          created_at?: string
          credits_granted: number
          id?: string
          notified_at?: string | null
          reason: Database["public"]["Enums"]["credit_reason"]
          referral_id: string
          referred_user_id?: string | null
          referrer_id?: string | null
        }
        Update: {
          created_at?: string
          credits_granted?: number
          id?: string
          notified_at?: string | null
          reason?: Database["public"]["Enums"]["credit_reason"]
          referral_id?: string
          referred_user_id?: string | null
          referrer_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "referral_reward_events_referral_id_fkey"
            columns: ["referral_id"]
            isOneToOne: false
            referencedRelation: "referrals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "referral_reward_events_referred_user_id_fkey"
            columns: ["referred_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "referral_reward_events_referrer_id_fkey"
            columns: ["referrer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      referral_shares: {
        Row: {
          channel: string
          created_at: string
          id: string
          surface: string
          user_id: string
        }
        Insert: {
          channel: string
          created_at?: string
          id?: string
          surface?: string
          user_id: string
        }
        Update: {
          channel?: string
          created_at?: string
          id?: string
          surface?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "referral_shares_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      referrals: {
        Row: {
          activated_at: string | null
          created_at: string
          id: string
          referred_user_id: string | null
          referrer_id: string | null
          reward_credits_referred: number
          reward_credits_referrer: number
          reward_withheld_reason: string | null
          signed_up_at: string | null
          status: Database["public"]["Enums"]["referral_status"]
        }
        Insert: {
          activated_at?: string | null
          created_at?: string
          id?: string
          referred_user_id?: string | null
          referrer_id?: string | null
          reward_credits_referred?: number
          reward_credits_referrer?: number
          reward_withheld_reason?: string | null
          signed_up_at?: string | null
          status?: Database["public"]["Enums"]["referral_status"]
        }
        Update: {
          activated_at?: string | null
          created_at?: string
          id?: string
          referred_user_id?: string | null
          referrer_id?: string | null
          reward_credits_referred?: number
          reward_credits_referrer?: number
          reward_withheld_reason?: string | null
          signed_up_at?: string | null
          status?: Database["public"]["Enums"]["referral_status"]
        }
        Relationships: [
          {
            foreignKeyName: "referrals_referred_user_id_fkey"
            columns: ["referred_user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "referrals_referrer_id_fkey"
            columns: ["referrer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      resume_builder_start_events: {
        Row: {
          created_at: string
          event_type: string
          id: string
          resume_id: string | null
          start_state: string
          user_id: string
        }
        Insert: {
          created_at?: string
          event_type: string
          id?: string
          resume_id?: string | null
          start_state: string
          user_id: string
        }
        Update: {
          created_at?: string
          event_type?: string
          id?: string
          resume_id?: string | null
          start_state?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "resume_builder_start_events_resume_id_fkey"
            columns: ["resume_id"]
            isOneToOne: false
            referencedRelation: "resumes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "resume_builder_start_events_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      resume_templates: {
        Row: {
          ats_safe: boolean
          created_at: string
          id: string
          industry_category: string
          is_premium: boolean
          name: string
          preview_asset_url: string | null
          slug: string
          structure_schema: Json
          unlock_cost_credits: number
        }
        Insert: {
          ats_safe?: boolean
          created_at?: string
          id?: string
          industry_category: string
          is_premium?: boolean
          name: string
          preview_asset_url?: string | null
          slug: string
          structure_schema?: Json
          unlock_cost_credits?: number
        }
        Update: {
          ats_safe?: boolean
          created_at?: string
          id?: string
          industry_category?: string
          is_premium?: boolean
          name?: string
          preview_asset_url?: string | null
          slug?: string
          structure_schema?: Json
          unlock_cost_credits?: number
        }
        Relationships: []
      }
      resumes: {
        Row: {
          content_changed_at: string
          created_at: string
          id: string
          is_base: boolean
          parse_confidence: string | null
          source: Database["public"]["Enums"]["resume_source"]
          structured_content: Json
          tailored_for_job_id: string | null
          template_id: string | null
          title: string
          updated_at: string
          user_id: string
        }
        Insert: {
          content_changed_at?: string
          created_at?: string
          id?: string
          is_base?: boolean
          parse_confidence?: string | null
          source?: Database["public"]["Enums"]["resume_source"]
          structured_content?: Json
          tailored_for_job_id?: string | null
          template_id?: string | null
          title?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          content_changed_at?: string
          created_at?: string
          id?: string
          is_base?: boolean
          parse_confidence?: string | null
          source?: Database["public"]["Enums"]["resume_source"]
          structured_content?: Json
          tailored_for_job_id?: string | null
          template_id?: string | null
          title?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "resumes_tailored_for_job_id_fkey"
            columns: ["tailored_for_job_id"]
            isOneToOne: false
            referencedRelation: "job_postings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "resumes_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "resume_templates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "resumes_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      scholarship_saves: {
        Row: {
          created_at: string
          deadline_reminder_sent_at: string | null
          id: string
          notes: string | null
          outcome_note: string | null
          scholarship_id: string
          status: Database["public"]["Enums"]["scholarship_save_status"]
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          deadline_reminder_sent_at?: string | null
          id?: string
          notes?: string | null
          outcome_note?: string | null
          scholarship_id: string
          status?: Database["public"]["Enums"]["scholarship_save_status"]
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          deadline_reminder_sent_at?: string | null
          id?: string
          notes?: string | null
          outcome_note?: string | null
          scholarship_id?: string
          status?: Database["public"]["Enums"]["scholarship_save_status"]
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "scholarship_saves_scholarship_id_fkey"
            columns: ["scholarship_id"]
            isOneToOne: false
            referencedRelation: "scholarships"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scholarship_saves_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      scholarships: {
        Row: {
          application_deadline: string | null
          close_at: string | null
          close_time: string | null
          close_tz: string | null
          created_at: string
          cycle_year: number | null
          deadline_note: string | null
          deadline_verified_at: string | null
          dedup_fingerprint: string
          degree_levels: Database["public"]["Enums"]["scholarship_degree_level"][]
          eligibility_age: string | null
          eligibility_nationalities: string[]
          eligibility_other: string | null
          eligibility_prior_degree: string | null
          field_tags: string[]
          funding_covers: string[]
          funding_type: Database["public"]["Enums"]["scholarship_funding_type"]
          host_institution: string | null
          id: string
          last_checked_at: string
          moderated_at: string | null
          moderated_by: string | null
          moderation_note: string | null
          moderation_status: Database["public"]["Enums"]["scholarship_moderation_status"]
          official_url: string
          program_name: string
          provider: string
          source_name: string | null
          updated_at: string
        }
        Insert: {
          application_deadline?: string | null
          close_at?: string | null
          close_time?: string | null
          close_tz?: string | null
          created_at?: string
          cycle_year?: number | null
          deadline_note?: string | null
          deadline_verified_at?: string | null
          dedup_fingerprint: string
          degree_levels?: Database["public"]["Enums"]["scholarship_degree_level"][]
          eligibility_age?: string | null
          eligibility_nationalities?: string[]
          eligibility_other?: string | null
          eligibility_prior_degree?: string | null
          field_tags?: string[]
          funding_covers?: string[]
          funding_type: Database["public"]["Enums"]["scholarship_funding_type"]
          host_institution?: string | null
          id?: string
          last_checked_at?: string
          moderated_at?: string | null
          moderated_by?: string | null
          moderation_note?: string | null
          moderation_status?: Database["public"]["Enums"]["scholarship_moderation_status"]
          official_url: string
          program_name: string
          provider: string
          source_name?: string | null
          updated_at?: string
        }
        Update: {
          application_deadline?: string | null
          close_at?: string | null
          close_time?: string | null
          close_tz?: string | null
          created_at?: string
          cycle_year?: number | null
          deadline_note?: string | null
          deadline_verified_at?: string | null
          dedup_fingerprint?: string
          degree_levels?: Database["public"]["Enums"]["scholarship_degree_level"][]
          eligibility_age?: string | null
          eligibility_nationalities?: string[]
          eligibility_other?: string | null
          eligibility_prior_degree?: string | null
          field_tags?: string[]
          funding_covers?: string[]
          funding_type?: Database["public"]["Enums"]["scholarship_funding_type"]
          host_institution?: string | null
          id?: string
          last_checked_at?: string
          moderated_at?: string | null
          moderated_by?: string | null
          moderation_note?: string | null
          moderation_status?: Database["public"]["Enums"]["scholarship_moderation_status"]
          official_url?: string
          program_name?: string
          provider?: string
          source_name?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "scholarships_moderated_by_fkey"
            columns: ["moderated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tailoring_result_cache: {
        Row: {
          cache_key: string
          created_at: string
          expires_at: string
          hit_count: number
          id: string
          include_cover_letter: boolean
          jd_text_hash: string
          last_hit_at: string | null
          result: Json
          resume_content_hash: string
        }
        Insert: {
          cache_key: string
          created_at?: string
          expires_at: string
          hit_count?: number
          id?: string
          include_cover_letter: boolean
          jd_text_hash: string
          last_hit_at?: string | null
          result: Json
          resume_content_hash: string
        }
        Update: {
          cache_key?: string
          created_at?: string
          expires_at?: string
          hit_count?: number
          id?: string
          include_cover_letter?: boolean
          jd_text_hash?: string
          last_hit_at?: string | null
          result?: Json
          resume_content_hash?: string
        }
        Relationships: []
      }
      talent_directory_boosts: {
        Row: {
          boosted_until: string | null
          credit_ledger_id: string | null
          days: number
          decided_at: string | null
          id: string
          requested_at: string
          status: string
          user_id: string
        }
        Insert: {
          boosted_until?: string | null
          credit_ledger_id?: string | null
          days: number
          decided_at?: string | null
          id?: string
          requested_at?: string
          status?: string
          user_id: string
        }
        Update: {
          boosted_until?: string | null
          credit_ledger_id?: string | null
          days?: number
          decided_at?: string | null
          id?: string
          requested_at?: string
          status?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "talent_directory_boosts_credit_ledger_id_fkey"
            columns: ["credit_ledger_id"]
            isOneToOne: false
            referencedRelation: "credit_ledger"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "talent_directory_boosts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      talent_directory_contact_requests: {
        Row: {
          candidate_id: string
          created_at: string
          decided_at: string | null
          id: string
          message: string
          organization_id: string
          requested_by: string | null
          status: string
        }
        Insert: {
          candidate_id: string
          created_at?: string
          decided_at?: string | null
          id?: string
          message: string
          organization_id: string
          requested_by?: string | null
          status?: string
        }
        Update: {
          candidate_id?: string
          created_at?: string
          decided_at?: string | null
          id?: string
          message?: string
          organization_id?: string
          requested_by?: string | null
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "talent_directory_contact_requests_candidate_id_fkey"
            columns: ["candidate_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "talent_directory_contact_requests_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "talent_directory_contact_requests_requested_by_fkey"
            columns: ["requested_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      talent_directory_plans: {
        Row: {
          duration_days: number
          id: string
          is_active: boolean
          name: string
          price_ngn: number
        }
        Insert: {
          duration_days?: number
          id?: string
          is_active?: boolean
          name: string
          price_ngn: number
        }
        Update: {
          duration_days?: number
          id?: string
          is_active?: boolean
          name?: string
          price_ngn?: number
        }
        Relationships: []
      }
      talent_directory_subscriptions: {
        Row: {
          authorization_code: string | null
          auto_renew_status: string | null
          created_at: string
          expires_at: string
          id: string
          last_renewal_failure_at: string | null
          next_renewal_date: string | null
          organization_id: string
          payment_transaction_id: string | null
          pending_renewal_reference: string | null
          plan_id: string
          renewal_attempt_count: number
          renewal_claimed_at: string | null
          renewal_reminder_sent_at: string | null
          started_at: string
          status: string
        }
        Insert: {
          authorization_code?: string | null
          auto_renew_status?: string | null
          created_at?: string
          expires_at: string
          id?: string
          last_renewal_failure_at?: string | null
          next_renewal_date?: string | null
          organization_id: string
          payment_transaction_id?: string | null
          pending_renewal_reference?: string | null
          plan_id: string
          renewal_attempt_count?: number
          renewal_claimed_at?: string | null
          renewal_reminder_sent_at?: string | null
          started_at?: string
          status?: string
        }
        Update: {
          authorization_code?: string | null
          auto_renew_status?: string | null
          created_at?: string
          expires_at?: string
          id?: string
          last_renewal_failure_at?: string | null
          next_renewal_date?: string | null
          organization_id?: string
          payment_transaction_id?: string | null
          pending_renewal_reference?: string | null
          plan_id?: string
          renewal_attempt_count?: number
          renewal_claimed_at?: string | null
          renewal_reminder_sent_at?: string | null
          started_at?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "talent_directory_subscriptions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "talent_directory_subscriptions_payment_transaction_id_fkey"
            columns: ["payment_transaction_id"]
            isOneToOne: false
            referencedRelation: "payment_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "talent_directory_subscriptions_plan_id_fkey"
            columns: ["plan_id"]
            isOneToOne: false
            referencedRelation: "talent_directory_plans"
            referencedColumns: ["id"]
          },
        ]
      }
      talent_directory_waitlist: {
        Row: {
          created_at: string
          id: string
          joined_by: string | null
          organization_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          joined_by?: string | null
          organization_id: string
        }
        Update: {
          created_at?: string
          id?: string
          joined_by?: string | null
          organization_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "talent_directory_waitlist_joined_by_fkey"
            columns: ["joined_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "talent_directory_waitlist_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: true
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      talent_portfolio_items: {
        Row: {
          created_at: string
          description: string | null
          id: string
          title: string
          url: string | null
          user_id: string
        }
        Insert: {
          created_at?: string
          description?: string | null
          id?: string
          title: string
          url?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          description?: string | null
          id?: string
          title?: string
          url?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "talent_portfolio_items_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      talent_verifications: {
        Row: {
          ai_feedback: string | null
          ai_score: number | null
          claimed_at: string | null
          credit_ledger_id: string | null
          decided_at: string | null
          flag_source: string | null
          id: string
          requested_at: string
          review_type: string
          reviewer_id: string | null
          reviewer_notes: string | null
          reviewer_paid_at: string | null
          reviewer_payout_ngn: number
          reviewer_payout_reference: string | null
          status: string
          target_industry: string | null
          target_role: string | null
          user_id: string
        }
        Insert: {
          ai_feedback?: string | null
          ai_score?: number | null
          claimed_at?: string | null
          credit_ledger_id?: string | null
          decided_at?: string | null
          flag_source?: string | null
          id?: string
          requested_at?: string
          review_type?: string
          reviewer_id?: string | null
          reviewer_notes?: string | null
          reviewer_paid_at?: string | null
          reviewer_payout_ngn?: number
          reviewer_payout_reference?: string | null
          status?: string
          target_industry?: string | null
          target_role?: string | null
          user_id: string
        }
        Update: {
          ai_feedback?: string | null
          ai_score?: number | null
          claimed_at?: string | null
          credit_ledger_id?: string | null
          decided_at?: string | null
          flag_source?: string | null
          id?: string
          requested_at?: string
          review_type?: string
          reviewer_id?: string | null
          reviewer_notes?: string | null
          reviewer_paid_at?: string | null
          reviewer_payout_ngn?: number
          reviewer_payout_reference?: string | null
          status?: string
          target_industry?: string | null
          target_role?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "talent_verifications_credit_ledger_id_fkey"
            columns: ["credit_ledger_id"]
            isOneToOne: false
            referencedRelation: "credit_ledger"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "talent_verifications_reviewer_id_fkey"
            columns: ["reviewer_id"]
            isOneToOne: false
            referencedRelation: "mentor_profiles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "talent_verifications_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      test_user_pool: {
        Row: {
          created_at: string
          leased_at: string | null
          leased_by: string | null
          prefix: string | null
          user_id: string
        }
        Insert: {
          created_at?: string
          leased_at?: string | null
          leased_by?: string | null
          prefix?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          leased_at?: string | null
          leased_by?: string | null
          prefix?: string | null
          user_id?: string
        }
        Relationships: []
      }
      user_notifications: {
        Row: {
          body: string
          created_at: string
          id: string
          link: string | null
          read_at: string | null
          title: string
          type: string
          user_id: string
        }
        Insert: {
          body: string
          created_at?: string
          id?: string
          link?: string | null
          read_at?: string | null
          title: string
          type: string
          user_id: string
        }
        Update: {
          body?: string
          created_at?: string
          id?: string
          link?: string | null
          read_at?: string | null
          title?: string
          type?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_notifications_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      user_passes: {
        Row: {
          authorization_code: string | null
          auto_renew: boolean
          auto_renew_status:
            | Database["public"]["Enums"]["pass_auto_renew_status"]
            | null
          created_at: string
          expires_at: string
          id: string
          last_renewal_failure_at: string | null
          next_renewal_date: string | null
          pass_id: string
          payment_method: Database["public"]["Enums"]["pass_payment_method"]
          payment_transaction_id: string | null
          pending_renewal_reference: string | null
          renewal_attempt_count: number
          renewal_claimed_at: string | null
          renewal_reminder_sent_at: string | null
          started_at: string
          status: string
          user_id: string | null
        }
        Insert: {
          authorization_code?: string | null
          auto_renew?: boolean
          auto_renew_status?:
            | Database["public"]["Enums"]["pass_auto_renew_status"]
            | null
          created_at?: string
          expires_at: string
          id?: string
          last_renewal_failure_at?: string | null
          next_renewal_date?: string | null
          pass_id: string
          payment_method: Database["public"]["Enums"]["pass_payment_method"]
          payment_transaction_id?: string | null
          pending_renewal_reference?: string | null
          renewal_attempt_count?: number
          renewal_claimed_at?: string | null
          renewal_reminder_sent_at?: string | null
          started_at?: string
          status?: string
          user_id?: string | null
        }
        Update: {
          authorization_code?: string | null
          auto_renew?: boolean
          auto_renew_status?:
            | Database["public"]["Enums"]["pass_auto_renew_status"]
            | null
          created_at?: string
          expires_at?: string
          id?: string
          last_renewal_failure_at?: string | null
          next_renewal_date?: string | null
          pass_id?: string
          payment_method?: Database["public"]["Enums"]["pass_payment_method"]
          payment_transaction_id?: string | null
          pending_renewal_reference?: string | null
          renewal_attempt_count?: number
          renewal_claimed_at?: string | null
          renewal_reminder_sent_at?: string | null
          started_at?: string
          status?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "user_passes_pass_id_fkey"
            columns: ["pass_id"]
            isOneToOne: false
            referencedRelation: "passes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_passes_payment_transaction_id_fkey"
            columns: ["payment_transaction_id"]
            isOneToOne: false
            referencedRelation: "payment_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_passes_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      user_template_unlocks: {
        Row: {
          id: string
          template_id: string
          unlocked_at: string
          user_id: string
        }
        Insert: {
          id?: string
          template_id: string
          unlocked_at?: string
          user_id: string
        }
        Update: {
          id?: string
          template_id?: string
          unlocked_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_template_unlocks_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "resume_templates"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      anonymous_demo_outcomes_7d: {
        Row: {
          attempts: number | null
          error_class: string | null
          last_at: string | null
          outcome: string | null
          reason: string | null
        }
        Relationships: []
      }
    }
    Functions: {
      account_deletion_blockers: {
        Args: { p_user_id: string }
        Returns: Json
      }
      account_deletion_confirm: {
        Args: { p_token_hash: string; p_user_id: string }
        Returns: Json
      }
      account_deletion_confirm_precheck: {
        Args: { p_token_hash: string; p_user_id: string }
        Returns: Json
      }
      account_deletion_stop_renewals: {
        Args: { p_user_id: string }
        Returns: Json
      }
      activate_talent_directory_subscription: {
        Args: {
          p_auto_renew: boolean
          p_authorization_code?: string
          p_payment_transaction_id: string
          p_subscription_id: string
        }
        Returns: {
          activated: boolean
          expires_at: string
          plan_name: string
          reason: string
        }[]
      }
      account_deletion_create_request: {
        Args: { p_token_hash: string; p_user_id: string }
        Returns: Json
      }
      account_deletion_restore: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      account_deletion_status: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      account_is_active: {
        Args: { p_user_id: string }
        Returns: boolean
      }
      application_applicant_is_active: {
        Args: { p_application_id: string }
        Returns: boolean
      }
      book_interview_slot: {
        Args: { p_slot: string; p_user: string }
        Returns: {
          booking_id: string
          ok: boolean
          outcome: string
          starts_at: string
        }[]
      }
      cancel_stale_interview_bookings: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      claim_interview_cancellation_emails: {
        Args: { p_limit?: number }
        Returns: {
          applicant_user_id: string
          application_id: string
          booking_id: string
          job_posting_id: string
          organization_id: string
          recipient: string
          starts_at: string
        }[]
      }
      claim_interview_reminders: {
        Args: { p_from: string; p_limit?: number; p_to: string }
        Returns: {
          applicant_user_id: string
          application_id: string
          booking_id: string
          duration_minutes: number
          job_posting_id: string
          organization_id: string
          starts_at: string
        }[]
      }
      create_interview_offer: {
        Args: { p_application: string; p_kind: string; p_note: string; p_slots: Json; p_user: string }
        Returns: {
          message_id: string
          offer_id: string
          ok: boolean
          outcome: string
        }[]
      }
      employer_new_applicant_counts: {
        Args: { p_organization_id: string }
        Returns: {
          job_posting_id: string
          new_count: number
        }[]
      }
      expire_interview_offers: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      interview_offer_state: {
        Args: { p_offer: string }
        Returns: string
      }
      interview_overlaps: {
        Args: { p_organization: string; p_slots: Json; p_user: string }
        Returns: {
          application_id: string
          booking_id: string
          duration_minutes: number
          job_posting_id: string
          slot_index: number
          starts_at: string
        }[]
      }
      mark_notification_sent: { Args: { p_id: string }; Returns: undefined }
      new_applicant_recipients: {
        Args: { p_organization: string }
        Returns: {
          email: string
          first_name: string
          mode: string
          user_id: string
        }[]
      }
      release_applicant_digest: {
        Args: { p_ids: string[] }
        Returns: number
      }
      release_applicant_instant: {
        Args: { p_application: string }
        Returns: boolean
      }
      release_interview_cancellation_email: {
        Args: { p_booking: string }
        Returns: boolean
      }
      release_interview_reminder: {
        Args: { p_booking: string }
        Returns: boolean
      }
      submission_applicant_is_active: {
        Args: { p_submission_id: string }
        Returns: boolean
      }
      function_acl_audit: {
        Args: Record<PropertyKey, never>
        Returns: {
          function_name: string
          identity_args: string
          security_definer: boolean
          search_path_config: string | null
          anon_exec: boolean
          authenticated_exec: boolean
          service_role_exec: boolean
          public_exec: boolean
        }[]
      }
      cancel_admin_message: {
        Args: { p_actor: string; p_message: string }
        Returns: undefined
      }
      cancel_stale_data_exports: {
        Args: never
        Returns: {
          attempt_id: string
          export_id: string
          user_id: string
        }[]
      }
      cancel_unused_data_export: {
        Args: { p_export_id: string; p_user_id: string }
        Returns: string
      }
      claim_data_export_download: {
        Args: { p_export_id: string; p_user_id: string }
        Returns: string
      }
      finish_data_export_attempt: {
        Args: {
          p_attempt_id: string
          p_export_id: string
          p_object_path: string
        }
        Returns: string
      }
      mark_data_export_object_deleted: {
        Args: { p_attempt_id: string; p_export_id: string; p_status?: string }
        Returns: string
      }
      swap_stale_data_export_attempt: {
        Args: {
          p_export_id: string
          p_new_attempt: string
          p_old_attempt: string
        }
        Returns: {
          export_id: string
          new_attempt_id: string
        }[]
      }
      account_deletion_fk_catalog: {
        Args: Record<PropertyKey, never>
        Returns: {
          child_table: string
          child_column: string
          parent_table: string
          on_delete: string
          nullable: boolean
        }[]
      }
      function_search_path_audit: {
        Args: Record<PropertyKey, never>
        Returns: {
          function_name: string
          identity_args: string
          security_definer: boolean
          search_path_config: string | null
        }[]
      }
      stuck_signed_up_referrals: {
        Args: Record<PropertyKey, never>
        Returns: {
          referral_id: string
          referrer_id: string | null
          referred_user_id: string
          signed_up_at: string
          qualifies_by: string
        }[]
      }
      add_test_pool_user: {
        Args: { p_lease_id: string; p_user_id: string }
        Returns: undefined
      }
      admin_create_operator: {
        Args: {
          p_actor: string
          p_display_name: string
          p_email: string
          p_role_id: string
          p_user_id: string
        }
        Returns: {
          ok: boolean
          reason: string
        }[]
      }
      admin_delete_role: {
        Args: { p_actor: string; p_role_id: string }
        Returns: {
          ok: boolean
          reason: string
        }[]
      }
      admin_email_eligible_recipients: {
        Args: { p_stream: string; p_user_ids: string[] }
        Returns: string[]
      }
      admin_has_permission: {
        Args: {
          p_admin: string
          p_permission: Database["public"]["Enums"]["admin_permission"]
        }
        Returns: boolean
      }
      admin_message_audit: {
        Args: { p_actor: string; p_message?: string }
        Returns: {
          actor_admin_id: string | null
          actor_email: string | null
          at: string
          detail: Json
          event: string
          id: string
          message_id: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "admin_message_events"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      admin_moderate_job_posting: {
        Args: {
          p_action: string
          p_actor: string
          p_id: string
          p_reason: string
        }
        Returns: {
          new_status: string
          ok: boolean
          reason: string
        }[]
      }
      admin_moderate_mentor_application: {
        Args: {
          p_actor: string
          p_decision: string
          p_mentor_user_id: string
          p_note: string
        }
        Returns: {
          ok: boolean
          reason: string
        }[]
      }
      admin_moderate_scholarship: {
        Args: {
          p_actor: string
          p_id: string
          p_note: string
          p_status: string
        }
        Returns: {
          ok: boolean
          reason: string
        }[]
      }
      admin_operators_covered: { Args: never; Returns: boolean }
      admin_permission_catalog: {
        Args: never
        Returns: {
          permission: Database["public"]["Enums"]["admin_permission"]
        }[]
      }
      admin_reinstate_mentor: {
        Args: { p_actor: string; p_mentor_user_id: string }
        Returns: {
          ok: boolean
          reason: string
        }[]
      }
      admin_session_validate: {
        Args: { p_token_hash: string }
        Returns: {
          admin_display_name: string
          admin_email: string
          admin_id: string
          session_expires_at: string
          session_id: string
        }[]
      }
      admin_set_feature_flag: {
        Args: { p_actor: string; p_enabled: boolean; p_key: string }
        Returns: {
          ok: boolean
          reason: string
        }[]
      }
      admin_set_operator: {
        Args: {
          p_actor: string
          p_disabled?: boolean
          p_role_id?: string
          p_target: string
        }
        Returns: {
          ok: boolean
          reason: string
        }[]
      }
      admin_suspend_mentor: {
        Args: { p_actor: string; p_mentor_user_id: string; p_note: string }
        Returns: {
          ok: boolean
          reason: string
        }[]
      }
      admin_triage_feedback: {
        Args: {
          p_actor: string
          p_id: string
          p_note: string
          p_status: string
        }
        Returns: {
          ok: boolean
          reason: string
        }[]
      }
      admin_update_course: {
        Args: {
          p_active?: boolean
          p_actor: string
          p_affiliate_url?: string
          p_id: string
          p_price_tier?: string
          p_provider?: string
          p_skill_tag?: string
          p_title?: string
        }
        Returns: {
          ok: boolean
          reason: string
        }[]
      }
      admin_update_operator: {
        Args: {
          p_actor: string
          p_disabled?: boolean
          p_role?: string
          p_target: string
        }
        Returns: {
          new_disabled_at: string
          new_role: string
          ok: boolean
          reason: string
        }[]
      }
      admin_upsert_role: {
        Args: {
          p_actor: string
          p_name: string
          p_permissions: Database["public"]["Enums"]["admin_permission"][]
          p_role_id: string
        }
        Returns: {
          ok: boolean
          reason: string
          role_id: string
        }[]
      }
      approve_admin_message: {
        Args: { p_actor: string; p_kind_confirmed: string; p_message: string }
        Returns: undefined
      }
      auto_apply_claim_submission: {
        Args: {
          p_credit_cost: number
          p_daily_cap: number
          p_free_per_week: number
          p_has_active_pass?: boolean
          p_min_score: number
          p_queue_id: string
          p_user_id: string
        }
        Returns: {
          charge: number
          job_posting_id: string
          ok: boolean
          pass_covered: boolean
          reason: string
          source_type: Database["public"]["Enums"]["job_source_type"]
        }[]
      }
      book_mentor_session: {
        Args: {
          p_availability_slot_id: string
          p_mentee_id: string
          p_session_type: string
        }
        Returns: {
          mentor_id: string
          price_ngn: number
          session_id: string
        }[]
      }
      cancel_unpaid_mentor_session: {
        Args: { p_mentee_id: string; p_session_id: string }
        Returns: boolean
      }
      charge_ad_campaign_day: {
        Args: { p_campaign_id: string; p_on_date?: string }
        Returns: {
          balance_after_ngn: number
          ok: boolean
          status: Database["public"]["Enums"]["ad_campaign_status"]
        }[]
      }
      check_and_activate_referral: {
        Args: { p_user_id: string }
        Returns: undefined
      }
      ci_test_lock_acquire: {
        Args: { p_holder: string; p_name: string; p_ttl_seconds?: number }
        Returns: boolean
      }
      ci_test_lock_release: {
        Args: { p_holder: string; p_name: string }
        Returns: boolean
      }
      admin_set_organization_premium: {
        Args: {
          p_admin_email: string
          p_admin_session_id: string
          p_admin_user_id: string
          p_organization_id: string
          p_premium_until: string
          p_reason: string
        }
        Returns: string
      }
      claim_ai_talent_verification: {
        Args: { p_user_id: string }
        Returns: {
          next_allowed_at: string | null
          ok: boolean
          reason: string | null
          verification_id: string | null
        }[]
      }
      claim_anonymous_demo_run: {
        Args: { p_daily_cap: number; p_ip_hash: string; p_visitor_id: string }
        Returns: {
          allowed: boolean
          reason: string
        }[]
      }
      claim_applicant_digest: {
        Args: { p_limit?: number; p_until: string }
        Returns: {
          already_announced: boolean
          application_id: string
          created_at: string
          is_first: boolean
          job_posting_id: string
          notification_id: string
          organization_id: string
        }[]
      }
      claim_applicant_instant: {
        Args: { p_application: string }
        Returns: {
          job_posting_id: string
          organization_id: string
        }[]
      }
      claim_applicant_message: {
        Args: {
          p_application_id: string
          p_body: string
          p_daily_limit?: number
          p_job_posting_id: string
          p_kind: string
          p_organization_id: string
          p_sender_user_id: string
          p_subject: string
        }
        Returns: string
      }
      claim_external_job_posting: {
        Args: {
          p_description: string
          p_external_job_posting_id: string
          p_location: string
          p_organization_id: string
          p_title: string
        }
        Returns: {
          job_posting_id: string
          ok: boolean
          reason: string
        }[]
      }
      claim_mentor_payout: {
        Args: { p_payout_id: string }
        Returns: {
          amount_ngn: number
          attempt_count: number
          id: string
          mentor_id: string
          pending_transfer_reference: string
          session_id: string
        }[]
      }
      claim_notification: {
        Args: {
          p_channel: string
          p_device?: string
          p_kind: string
          p_subject: string
          p_user: string
          p_window?: string
        }
        Returns: {
          id: string
          refused: string
        }[]
      }
      claim_talent_verification_review: {
        Args: { p_reviewer_id: string; p_verification_id: string }
        Returns: {
          ok: boolean
          reason: string
        }[]
      }
      claim_job_expiry_reminder: {
        Args: { p_job_posting_id: string; p_now?: string; p_token_hash: string }
        Returns: {
          closes_at: string
        }[]
      }
      claim_test_pool_user: {
        Args: {
          p_lease_id: string
          p_new_email: string
          p_prefix: string
          p_stale_after_seconds?: number
        }
        Returns: string
      }
      cleanup_expired_tailoring_cache: { Args: never; Returns: undefined }
      consume_anonymous_rate_limit: {
        Args: {
          p_bucket: string
          p_key: string
          p_limit: number
          p_window_seconds: number
        }
        Returns: {
          allowed: boolean
          resets_at: string
          used: number
        }[]
      }
      consume_rate_limit: {
        Args: {
          p_bucket: string
          p_limit: number
          p_user_id: string
          p_window_seconds: number
        }
        Returns: {
          allowed: boolean
          resets_at: string
          used: number
        }[]
      }
      count_rewarded_referrals_last_30d: {
        Args: { p_exclude_referral_id?: string; p_referrer_id: string }
        Returns: number
      }
      credit_ad_wallet: {
        Args: {
          p_actor_user_id?: string
          p_amount_ngn: number
          p_organization_id: string
          p_paystack_reference?: string
          p_reason?: Database["public"]["Enums"]["ad_wallet_reason"]
        }
        Returns: {
          already_applied: boolean
          balance_after_ngn: number
          ok: boolean
        }[]
      }
      data_api_grants_snapshot: {
        Args: never
        Returns: {
          grantee: string
          privilege_type: string
          table_name: string
        }[]
      }
      debit_ad_wallet: {
        Args: {
          p_actor_user_id?: string
          p_amount_ngn: number
          p_organization_id: string
          p_reason?: Database["public"]["Enums"]["ad_wallet_reason"]
          p_related_entity_id?: string
        }
        Returns: {
          balance_after_ngn: number
          low_balance: boolean
          ok: boolean
        }[]
      }
      delete_resume_with_snapshot: {
        Args: { p_resume_id: string; p_user_id: string }
        Returns: {
          applications_snapshotted: number
          ok: boolean
          reason: string
        }[]
      }
      due_job_expiry_reminders: {
        Args: { p_limit?: number; p_now?: string }
        Returns: {
          closes_at: string
          job_posting_id: string
          organization_id: string
          title: string
        }[]
      }
      job_expiry_function_definition: { Args: { p_name: string }; Returns: string }
      job_posting_delete_unreferenced: {
        Args: { p_closed_before: string; p_ids: string[]; p_run_id?: string }
        Returns: { deleted_banner_path: string; deleted_job_id: string }[]
      }
      job_posting_reference_report: {
        Args: never
        Returns: { checked: boolean; exempt: boolean; on_delete: string; referencing_column: string; referencing_table: string }[]
      }
      expiry_reminder_window_ok: {
        Args: { p_closes_at: string; p_now: string }
        Returns: boolean
      }
      expires_at_source_backfill: {
        Args: { p_created_at: string; p_expires_at: string }
        Returns: string
      }
      expires_at_source_resolve: {
        Args: { p_closing_date_source: string; p_created_at: string; p_expires_at: string }
        Returns: string
      }
      redeem_job_expiry_extend_token: {
        Args: { p_now?: string; p_token_hash: string }
        Returns: {
          job_posting_id: string
          new_expires_at: string
          outcome: string
          title: string
        }[]
      }
      email_unsubscribe: {
        Args: { p_subscribed?: boolean; p_token: string }
        Returns: {
          job_match_digest: boolean
          matched: boolean
        }[]
      }
      email_unsubscribe_stream: {
        Args: { p_stream: string; p_subscribed?: boolean; p_token: string }
        Returns: {
          matched: boolean
        }[]
      }
      employer_application_screening_answers: {
        Args: { p_application_id: string }
        Returns: {
          answer_number: number | null
          answer_text: string | null
          answer_yes_no: boolean | null
          farah_review_status: string | null
          farah_summary: string | null
          farah_tier: string | null
          passed: boolean | null
          question_text: string
          question_type: string
          required: boolean
          screening_mode: string
        }[]
      }
      employer_job_applicants: {
        Args: { p_job_posting_id: string }
        Returns: {
          application_id: string
          applied_at: string
          first_name: string
          last_name: string
          match_score: number | null
          match_tier: string | null
          matched_skills: Json | null
          missing_skills: Json | null
          resume_id: string
          screening_passed: boolean | null
          seniority_alignment: string | null
          status: Database["public"]["Enums"]["applicant_review_status"]
          talent_review_type: string | null
          talent_verification_status: string | null
          talent_verified_at: string | null
        }[]
      }
      employer_resume_view_context: {
        Args: { p_application_id: string }
        Returns: {
          company_name: string
          job_title: string
          seeker_id: string
        }[]
      }
      employer_view_resume: {
        Args: { p_application_id: string }
        Returns: {
          structured_content: Json
          template_slug: string
        }[]
      }
      notification_in_quiet_hours: {
        Args: { p_instant: string; p_zone: string }
        Returns: boolean
      }
      open_mentor_slots: {
        Args: { p_mentor_ids: string[]; p_now?: string }
        Returns: {
          id: string
          mentor_id: string
          start_at: string
          end_at: string
        }[]
      }
      expire_unpaid_mentor_sessions: {
        Args: { p_now?: string }
        Returns: {
          session_id: string
          slot_id: string
        }[]
      }
      fulfill_credit_pack_or_pass: {
        Args: {
          p_authorization_code?: string
          p_channel: string
          p_transaction_id: string
        }
        Returns: {
          claimed: boolean
          credits_granted: number
          pass_name: string
          product_type: Database["public"]["Enums"]["payment_product_type"]
        }[]
      }
      generate_referral_code: { Args: never; Returns: string }
      get_job_apply_link: { Args: { p_job_id: string }; Returns: string }
      grant_credits_atomic: {
        Args: {
          p_amount: number
          p_reason: Database["public"]["Enums"]["credit_reason"]
          p_related_entity_id?: string
          p_user_id: string
        }
        Returns: number
      }
      grant_referral_reward: {
        Args: {
          p_amount: number
          p_reason: Database["public"]["Enums"]["credit_reason"]
          p_referral_id: string
          p_referrer_id: string
        }
        Returns: undefined
      }
      has_visible_characters: { Args: { value: string }; Returns: boolean }
      internal_applicant_counts: {
        Args: { p_job_ids: string[] }
        Returns: {
          applicant_count: number
          job_posting_id: string
        }[]
      }
      is_org_member: { Args: { p_organization_id: string }; Returns: boolean }
      is_org_member_for_application: {
        Args: { p_application_id: string }
        Returns: boolean
      }
      is_valid_referral_code: { Args: { p_code: string }; Returns: boolean }
      job_landing_facet_counts: {
        Args: { p_floor: string }
        Returns: {
          abuja_count: number
          ghana_count: number
          kenya_count: number
          lagos_count: number
          nairobi_count: number
          nigeria_count: number
          remote_count: number
          south_africa_count: number
        }[]
      }
      apply_job_supersession: {
        Args: { p_companies?: string[] }
        Returns: {
          restored: number
          superseded: number
        }[]
      }
      job_supersession_plan: {
        Args: { p_companies?: string[] }
        Returns: {
          company_name: string
          external_url: string
          group_size: number
          job_id: string
          keeper_external_url: string
          keeper_id: string
          keeper_posted_at: string
          location: string
          posted_at: string
          title: string
        }[]
      }
      superseded_job_target: {
        Args: { p_id: string }
        Returns: string
      }
      job_posting_claim_candidates: {
        Args: { p_organization_id: string }
        Returns: {
          company_name: string
          confidence: string
          external_source: string
          external_url: string
          id: string
          location: string
          posted_at: string
          title: string
        }[]
      }
      job_posting_external_host: { Args: { p_url: string }; Returns: string }
      job_posting_is_open: {
        Args: {
          p_expires_at: string
          p_status: Database["public"]["Enums"]["job_status"]
        }
        Returns: boolean
      }
      list_applied_migrations: {
        Args: never
        Returns: {
          name: string
        }[]
      }
      mark_mentor_session_confirmed: {
        Args: {
          p_meeting_link: string
          p_mentor_id: string
          p_session_id: string
        }
        Returns: boolean
      }
      mentor_public_names: {
        Args: { p_mentor_ids: string[] }
        Returns: {
          display_name: string
          first_name: string
          last_name: string
          user_id: string
        }[]
      }
      mentorship_session_counterparty_names: {
        Args: { p_user_ids: string[] }
        Returns: {
          display_name: string
          first_name: string
          last_name: string
          user_id: string
        }[]
      }
      normalize_company_name: { Args: { p_name: string }; Returns: string }
      normalize_email_for_self_referral: {
        Args: { p_email: string }
        Returns: string
      }
      operator_credential_events: {
        Args: { p_since?: string }
        Returns: {
          event_action: string
          event_ip: string
          occurred_at: string
          operator_email: string
          operator_id: string
        }[]
      }
      org_application_counts: {
        Args: { p_organization_id: string }
        Returns: {
          application_count: number
          job_posting_id: string
        }[]
      }
      pause_ad_campaign: {
        Args: { p_campaign_id: string }
        Returns: Database["public"]["Enums"]["ad_campaign_status"]
      }
      pause_admin_message_send: {
        Args: { p_message: string; p_reason: string }
        Returns: undefined
      }
      prepare_admin_message: {
        Args: { p_actor: string; p_max_audience: number; p_message: string }
        Returns: number
      }
      proactive_match_alert_set_preference: {
        Args: { p_enabled?: boolean; p_token: string }
        Returns: {
          matched: boolean
          proactive_match_alert: boolean
        }[]
      }
      promoted_jobs: {
        Args: {
          p_limit?: number
          p_min_score?: number
          p_seniorities?: Database["public"]["Enums"]["seniority_level"][]
          p_work_types?: Database["public"]["Enums"]["work_type"][]
        }
        Returns: {
          campaign_id: string
          job_posting_id: string
          match_score: number
        }[]
      }
      prune_notification_deliveries: {
        Args: { p_older_than_days?: number }
        Returns: number
      }
      record_ad_event: {
        Args: {
          p_campaign_id: string
          p_event_type: Database["public"]["Enums"]["ad_event_type"]
          p_job_posting_id: string
          p_surface?: string
          p_user_id: string
        }
        Returns: boolean
      }
      record_apply_link_click: { Args: { p_job_id: string }; Returns: undefined }
      record_admin_message_test: {
        Args: { p_actor: string; p_message: string }
        Returns: undefined
      }
      record_employer_resume_view: {
        Args: { p_application_id: string }
        Returns: boolean
      }
      record_farah_screening_review: {
        Args: {
          p_amount_ngn: number
          p_application_id: string
          p_question_id: string
          p_summary: string
          p_tier: string
        }
        Returns: { balance_after_ngn: number; ok: boolean; status: string }[]
      }
      record_tailoring_cache_hit: {
        Args: { p_cache_key: string }
        Returns: undefined
      }
      referral_leaderboard: {
        Args: { p_limit?: number; p_period_end: string; p_period_start: string }
        Returns: {
          activated_count: number
          display_name: string
          rank: number
        }[]
      }
      register_push_subscription: {
        Args: {
          p_auth: string
          p_endpoint: string
          p_p256dh: string
          p_timezone?: string
          p_ua: string
        }
        Returns: string
      }
      release_anonymous_demo_run: {
        Args: { p_ip_hash: string; p_visitor_id: string }
        Returns: undefined
      }
      release_notification: {
        Args: { p_id: string; p_reason: string }
        Returns: undefined
      }
      release_stale_verification_claims: {
        Args: { p_now?: string; p_older_than?: string }
        Returns: number
      }
      release_talent_verification_claim: {
        Args: { p_user_id: string; p_verification_id: string }
        Returns: undefined
      }
      release_talent_verification_review_claim: {
        Args: { p_reviewer_id: string; p_verification_id: string }
        Returns: boolean
      }
      release_test_pool_user: {
        Args: { p_lease_id: string; p_user_id: string }
        Returns: undefined
      }
      request_talent_directory_contact: {
        Args: {
          p_candidate_id: string
          p_message: string
          p_organization_id: string
          p_requested_by: string
        }
        Returns: {
          ok: boolean
          reason: string
          request_id: string | null
        }[]
      }
      reset_test_pool_user: {
        Args: { p_new_email: string; p_user_id: string }
        Returns: undefined
      }
      resolve_admin_segment: {
        Args: { p_actor: string; p_key: string; p_params: Json }
        Returns: string[]
      }
      resolve_flagged_talent_verification: {
        Args: { p_feedback: string; p_flag_source: string; p_user_id: string; p_verification_id: string }
        Returns: boolean
      }
      resolve_stale_claim: {
        Args: { p_actor: string; p_id: string; p_resolution: string }
        Returns: undefined
      }
      resolve_talent_directory_boost: {
        Args: { p_boost_id: string; p_days: number; p_user_id: string }
        Returns: string
      }
      resolve_talent_verification: {
        Args: {
          p_feedback: string
          p_reviewer_id?: string
          p_reviewer_notes?: string
          p_score: number
          p_user_id: string
          p_verification_id: string
          p_verified: boolean
        }
        Returns: boolean
      }
      respond_to_talent_directory_contact_request: {
        Args: { p_approve: boolean; p_candidate_id: string; p_request_id: string }
        Returns: boolean
      }
      resume_ad_campaign: {
        Args: { p_actor_user_id?: string; p_campaign_id: string }
        Returns: {
          balance_after_ngn: number
          ok: boolean
          status: Database["public"]["Enums"]["ad_campaign_status"]
        }[]
      }
      scholarship_deadline_alert_set_preference: {
        Args: { p_enabled?: boolean; p_token: string }
        Returns: {
          matched: boolean
          scholarship_deadline_alert: boolean
        }[]
      }
      resume_admin_message_send: {
        Args: { p_actor: string; p_message: string }
        Returns: undefined
      }
      scholarship_close_instant: {
        Args: { p_close_time: string; p_close_tz: string; p_deadline: string }
        Returns: string
      }
      scholarship_is_open: {
        Args: { p_close_time: string; p_close_tz: string; p_deadline: string; p_now?: string }
        Returns: boolean
      }
      scholarship_landing_facet_counts_at: {
        Args: { p_now: string }
        Returns: {
          bsc_count: number
          fully_funded_count: number
          msc_count: number
          other_count: number
          phd_count: number
          postgraduate_diploma_count: number
        }[]
      }
      scholarship_landing_facet_counts: {
        Args: { p_today: string }
        Returns: {
          bsc_count: number
          fully_funded_count: number
          msc_count: number
          other_count: number
          phd_count: number
          postgraduate_diploma_count: number
        }[]
      }
      search_job_postings: {
        Args: {
          p_ids?: string[]
          p_query: string
          p_seniorities?: Database["public"]["Enums"]["seniority_level"][]
          p_since: string
          p_source_type?: Database["public"]["Enums"]["job_source_type"]
          p_work_types?: Database["public"]["Enums"]["work_type"][]
        }
        Returns: {
          company_logo_url: string
          company_name: string
          created_at: string
          dedup_fingerprint: string
          description: string
          employment_type: Database["public"]["Enums"]["employment_type"]
          expires_at: string
          external_source: string
          external_url: string
          id: string
          last_checked_at: string
          location: string
          organization_id: string
          posted_at: string
          rank: number
          removal_reason: string
          removed_at: string
          removed_by: string
          salary_currency: string
          salary_max: number
          salary_min: number
          salary_unit: Database["public"]["Enums"]["salary_unit"]
          seniority: Database["public"]["Enums"]["seniority_level"]
          source_type: Database["public"]["Enums"]["job_source_type"]
          status: Database["public"]["Enums"]["job_status"]
          structured_jd: Json
          title: string
          work_type: Database["public"]["Enums"]["work_type"]
          years_experience_min: number
        }[]
      }
      seeker_application_view_status: {
        Args: { p_application_ids: string[] }
        Returns: {
          application_id: string
          first_viewed_at: string
        }[]
      }
      set_ad_campaign_review: {
        Args: {
          p_approve: boolean
          p_campaign_id: string
          p_note?: string
          p_reviewer_id: string
        }
        Returns: Database["public"]["Enums"]["ad_campaign_status"]
      }
      set_job_apply_link: {
        Args: { p_actor: string; p_ats_confirmed: boolean; p_job_id: string; p_kind: string; p_url: string }
        Returns: undefined
      }
      set_job_apply_email: {
        Args: { p_address: string; p_job_id: string }
        Returns: undefined
      }
      set_notification_setting: {
        Args: { p_actor: string; p_key: string; p_value: number }
        Returns: undefined
      }
      settle_late_mentor_payment: {
        Args: { p_now?: string; p_session_id: string }
        Returns: string
      }
      spend_credits_atomic: {
        Args: {
          p_amount: number
          p_reason: Database["public"]["Enums"]["credit_reason"]
          p_related_entity_id?: string
          p_user_id: string
        }
        Returns: {
          balance_after: number
          ok: boolean
        }[]
      }
      stale_notification_claims: {
        Args: { p_channel: string; p_older_than: string }
        Returns: {
          channel: string
          claimed_at: string
          id: string
          kind: string
        }[]
      }
      start_admin_message_send: {
        Args: { p_actor: string; p_message: string }
        Returns: string
      }
      storage_bucket_usage: {
        Args: never
        Returns: {
          bucket_id: string
          bytes: number
          is_public: boolean
          object_count: number
        }[]
      }
      submit_ad_campaign_for_review: {
        Args: { p_actor_user_id: string; p_campaign_id: string }
        Returns: Database["public"]["Enums"]["ad_campaign_status"]
      }
      submit_admin_message: {
        Args: { p_actor: string; p_message: string }
        Returns: undefined
      }
      submit_assessment_response: {
        Args: {
          p_application_id: string
          p_response_files: Json
          p_response_link: string | null
          p_response_text: string | null
        }
        Returns: boolean
      }
      submit_screening_answers: {
        Args: { p_answers: Json; p_application_id: string }
        Returns: boolean
      }
      sync_mentor_payout_rows: { Args: never; Returns: number }
      table_privilege_snapshot: {
        Args: never
        Returns: {
          grantee: string
          object_name: string
          privilege_type: string
          source: string
        }[]
      }
      talent_directory_listed_count: { Args: never; Returns: number }
      talent_directory_listed_ids: { Args: never; Returns: string[] }
      talent_directory_portfolio_items: {
        Args: { p_candidate_id: string }
        Returns: {
          description: string
          id: string
          title: string
          url: string
        }[]
      }
      talent_directory_preview: { Args: never; Returns: Json }
      talent_directory_preview_for: { Args: { p_ids: string[] }; Returns: Json }
      talent_directory_promoted_ids: {
        Args: { p_available_for_hire?: boolean; p_bucket: number; p_cap?: number; p_only_ids?: string[]; p_remote_ready?: boolean }
        Returns: { id: string; pos: number }[]
      }
      talent_directory_role_family: { Args: { p_title: string }; Returns: string }
      talent_directory_search: {
        Args: {
          p_available_for_hire?: boolean
          p_candidate_id?: string
          p_limit?: number
          p_offset?: number
          p_remote_ready?: boolean
        }
        Returns: {
          available_for_hire: boolean
          country: string
          earliest_start_date: string
          first_name: string
          last_name: string
          remote_ready: boolean
          review_type: string
          section: string
          user_id: string
          verified_at: string
        }[]
      }
      talent_directory_years_band: { Args: { p_years: number }; Returns: string }
      talent_verification_my_claims: {
        Args: never
        Returns: {
          claimed_at: string
          id: string
          requested_at: string
          target_industry: string
          target_role: string
        }[]
      }
      talent_verification_review_detail: {
        Args: { p_verification_id: string }
        Returns: {
          candidate_first_name: string
          candidate_id: string
          candidate_last_name: string
          id: string
          requested_at: string
          resume: Json
          status: string
          target_industry: string
          target_role: string
        }[]
      }
      talent_verification_review_queue: {
        Args: { p_limit?: number }
        Returns: {
          expertise_match: boolean
          id: string
          requested_at: string
          target_industry: string
          target_role: string
        }[]
      }
      touch_last_active: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      unread_notification_count: { Args: { p_user: string }; Returns: number }
      win_back_email_set_preference: {
        Args: { p_enabled?: boolean; p_token: string }
        Returns: {
          matched: boolean
          win_back_email: boolean
        }[]
      }
    }
    Enums: {
      ad_campaign_status:
        | "draft"
        | "pending_review"
        | "rejected"
        | "active"
        | "paused_by_employer"
        | "paused_insufficient_funds"
        | "completed"
      ad_event_type: "impression" | "click" | "apply"
      ad_wallet_reason:
        | "topup"
        | "campaign_charge"
        | "admin_adjustment"
        | "reversal"
        | "farah_screening_charge"
        | "farah_jd_draft_charge"
        | "farah_message_draft_charge"
      admin_permission:
        | "scholarships"
        | "reported_postings"
        | "ad_campaigns"
        | "feedback"
        | "courses"
        | "operations"
        | "finance"
        | "people"
        | "operators"
        | "blog"
        | "feature_flags"
        | "people_list"
        | "employer_verification"
        | "job_review"
        | "mentor_review"
        | "data_export"
        | "user_messaging"
        | "jobs_import"
      applicant_review_status:
        | "new"
        | "reviewing"
        | "shortlisted"
        | "interviewing"
        | "hired"
        | "not_a_fit"
      application_source: "internal_apply" | "manual" | "auto_apply"
      application_stage:
        | "saved"
        | "applied"
        | "interviewing"
        | "offer"
        | "hired"
        | "rejected"
        | "archived"
      auto_apply_status:
        | "pending"
        | "submitted"
        | "handed_off"
        | "dismissed"
        | "expired"
      credit_gate_outcome:
        | "proceeded"
        | "blocked_insufficient_credits"
        | "covered_by_pass"
        | "covered_by_free_allowance"
      credit_reason:
        | "signup_grant"
        | "tailoring_run"
        | "cover_letter_run"
        | "template_unlock"
        | "purchase"
        | "referral_reward_referrer"
        | "referral_reward_referred"
        | "admin_adjustment"
        | "referral_signup_bonus"
        | "referral_activation_bonus"
        | "bullet_rewrite"
        | "scholarship_eligibility_check"
        | "scholarship_sop_draft"
        | "auto_apply_run"
        | "pricing_rebase_4x"
        | "farah_chat_message"
        | "talent_directory_verification"
        | "talent_directory_boost"
        | "talent_directory_human_review"
      employment_type: "full_time" | "part_time" | "contract" | "internship"
      farah_message_role: "user" | "farah"
      feedback_category: "bug" | "idea" | "other"
      feedback_status: "new" | "in_review" | "resolved" | "declined"
      job_report_reason:
        | "scam"
        | "closed_but_listed"
        | "discriminatory"
        | "other"
      job_source_type: "internal" | "external"
      job_status: "open" | "closed" | "removed" | "draft"
      market_segment: "home" | "diaspora"
      org_member_role: "owner" | "admin"
      pass_auto_renew_status: "active" | "canceled" | "lapsed"
      pass_payment_method: "card" | "mobile_money"
      payment_product_type:
        | "credit_pack"
        | "pass"
        | "ad_wallet_topup"
        | "mentor_session"
        | "talent_directory_subscription"
      payment_status: "pending" | "success" | "failed" | "needs_refund"
      referral_status: "invited" | "signed_up" | "activated"
      resume_source: "uploaded" | "builder" | "tailored"
      salary_unit: "hour" | "day" | "week" | "month" | "year"
      scholarship_degree_level:
        | "bsc"
        | "msc"
        | "phd"
        | "postgraduate_diploma"
        | "other"
      scholarship_funding_type: "full" | "partial"
      scholarship_moderation_status: "pending" | "verified" | "rejected"
      scholarship_save_status: "saved" | "applying" | "submitted" | "outcome"
      seniority_level: "entry" | "mid" | "senior" | "lead" | "executive"
      work_type: "remote" | "hybrid" | "onsite"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      ad_campaign_status: [
        "draft",
        "pending_review",
        "rejected",
        "active",
        "paused_by_employer",
        "paused_insufficient_funds",
        "completed",
      ],
      ad_event_type: ["impression", "click", "apply"],
      ad_wallet_reason: [
        "topup",
        "campaign_charge",
        "admin_adjustment",
        "reversal",
        "farah_screening_charge",
        "farah_jd_draft_charge",
        "farah_message_draft_charge",
      ],
      admin_permission: [
        "scholarships",
        "reported_postings",
        "ad_campaigns",
        "feedback",
        "courses",
        "operations",
        "finance",
        "people",
        "operators",
        "blog",
        "feature_flags",
        "people_list",
        "employer_verification",
        "job_review",
        "mentor_review",
        "data_export",
        "user_messaging",
        "jobs_import",
      ],
      applicant_review_status: [
        "new",
        "reviewing",
        "shortlisted",
        "interviewing",
        "hired",
        "not_a_fit",
      ],
      application_source: ["internal_apply", "manual", "auto_apply"],
      application_stage: [
        "saved",
        "applied",
        "interviewing",
        "offer",
        "hired",
        "rejected",
        "archived",
      ],
      auto_apply_status: [
        "pending",
        "submitted",
        "handed_off",
        "dismissed",
        "expired",
      ],
      credit_gate_outcome: [
        "proceeded",
        "blocked_insufficient_credits",
        "covered_by_pass",
        "covered_by_free_allowance",
      ],
      credit_reason: [
        "signup_grant",
        "tailoring_run",
        "cover_letter_run",
        "template_unlock",
        "purchase",
        "referral_reward_referrer",
        "referral_reward_referred",
        "admin_adjustment",
        "referral_signup_bonus",
        "referral_activation_bonus",
        "bullet_rewrite",
        "scholarship_eligibility_check",
        "scholarship_sop_draft",
        "auto_apply_run",
        "pricing_rebase_4x",
        "farah_chat_message",
        "talent_directory_verification",
        "talent_directory_boost",
        "talent_directory_human_review",
      ],
      employment_type: ["full_time", "part_time", "contract", "internship"],
      farah_message_role: ["user", "farah"],
      feedback_category: ["bug", "idea", "other"],
      feedback_status: ["new", "in_review", "resolved", "declined"],
      job_report_reason: [
        "scam",
        "closed_but_listed",
        "discriminatory",
        "other",
      ],
      job_source_type: ["internal", "external"],
      job_status: ["open", "closed", "removed", "draft"],
      market_segment: ["home", "diaspora"],
      org_member_role: ["owner", "admin"],
      pass_auto_renew_status: ["active", "canceled", "lapsed"],
      pass_payment_method: ["card", "mobile_money"],
      payment_product_type: [
        "credit_pack",
        "pass",
        "ad_wallet_topup",
        "mentor_session",
        "talent_directory_subscription",
      ],
      payment_status: ["pending", "success", "failed", "needs_refund"],
      referral_status: ["invited", "signed_up", "activated"],
      resume_source: ["uploaded", "builder", "tailored"],
      salary_unit: ["hour", "day", "week", "month", "year"],
      scholarship_degree_level: [
        "bsc",
        "msc",
        "phd",
        "postgraduate_diploma",
        "other",
      ],
      scholarship_funding_type: ["full", "partial"],
      scholarship_moderation_status: ["pending", "verified", "rejected"],
      scholarship_save_status: ["saved", "applying", "submitted", "outcome"],
      seniority_level: ["entry", "mid", "senior", "lead", "executive"],
      work_type: ["remote", "hybrid", "onsite"],
    },
  },
} as const
