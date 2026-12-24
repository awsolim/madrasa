export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  public: {
    Tables: {
      program_cycle_adjustments: {
        Row: import("@/lib/finance/cycle-adjustment").CycleAdjustmentRecord;
        Insert: Omit<import("@/lib/finance/cycle-adjustment").CycleAdjustmentRecord, "id" | "created_at" | "applied_at" | "provider_ref" | "lease_until" | "status"> & { status?: string };
        Update: Partial<import("@/lib/finance/cycle-adjustment").CycleAdjustmentRecord>;
        Relationships: [];
      };
      enrollment_completion_reminders: {
        Row: { request_id: string; program_id: string; recipient_profile_id: string; actor_profile_id: string; attempt_id: string; attempted_at: string; sent_at: string | null; status: string };
        Insert: { request_id: string; program_id: string; recipient_profile_id: string; actor_profile_id: string; status: string };
        Update: { status?: string; sent_at?: string | null };
        Relationships: [];
      };
      subscription_payment_method_updates: {
        Row: { subscription_id: string; operation_id: string; actor_profile_id: string; checkout_session_id: string | null; status: string; lease_until: string | null; requested_at: string; completed_at: string | null };
        Insert: { subscription_id: string; actor_profile_id: string };
        Update: { checkout_session_id?: string; status?: string; lease_until?: string | null; completed_at?: string };
        Relationships: [];
      };
      invoice_payment_reminders: {
        Row: { program_id: string; invoice_id: string; student_profile_id: string; recipient_profile_id: string; actor_profile_id: string; attempt_id: string; attempted_at: string; sent_at: string | null; status: string };
        Insert: { program_id: string; invoice_id: string; student_profile_id: string; recipient_profile_id: string; actor_profile_id: string; status: string };
        Update: { status?: string; sent_at?: string | null };
        Relationships: [];
      };
      mosques: {
        Row: {
          id: string;
          name: string;
          slug: string;
          logo_url: string | null;
          pwa_name: string | null;
          short_name: string | null;
          app_icon_url: string | null;
          picture_url: string | null;
          address: string | null;
          primary_color: string | null;
          secondary_color: string | null;
          stripe_account_id: string | null;
          welcome_title: string | null;
          welcome_description: string | null;
          features: Json | null;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["mosques"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["mosques"]["Row"]>;
        Relationships: [];
      };
      programs: {
        Row: {
          id: string;
          public_slug?: string | null;
          required_program_track_id?: string | null;
          track_transition_month?: string | null;
          track_transition_price_cents?: number | null;
          mosque_id: string;
          teacher_profile_id: string | null;
          director_profile_id: string | null;
          internal_name: string | null;
          title: string;
          summary: string | null;
          description: string | null;
          category: string | null;
          program_type: string;
          publication_status: string;
          application_status: string;
          lifecycle_status: string;
          access_ends_at?: string | null;
          lifecycle_operation_id?: string | null;
          application_mode: string;
          accepting_applications: boolean;
          application_open_at: string | null;
          application_close_at: string | null;
          waitlist_enabled: boolean;
          capacity_behavior: string;
          default_capacity: number | null;
          duration_type: string;
          start_now: boolean;
          start_date: string | null;
          end_date: string | null;
          duration_months: number | null;
          is_ongoing: boolean;
          schedule_pattern: string;
          registration_deadline_at: string | null;
          location: string | null;
          room: string | null;
          room_area: string | null;
          is_active: boolean;
          is_paid: boolean;
          payment_kind: string;
          billing_start_behavior: string;
          monthly_billing_anchor: string;
          offers_monthly_payment: boolean;
          offers_annual_payment: boolean;
          billing_end_behavior: string;
          billing_duration_months: number | null;
          allow_custom_prices: boolean;
          allow_waived_payments: boolean;
          manual_payment_note: string | null;
          financial_assistance_note: string | null;
          receipt_note: string | null;
          tax_receipt_policy: string;
          contact_name: string | null;
          contact_email: string | null;
          contact_phone: string | null;
          cover_price_label_enabled: boolean;
          cover_price_label: string | null;
          thumbnail_url: string | null;
          price_monthly_cents: number | null;
          price_annual_cents: number | null;
          stripe_product_id: string | null;
          stripe_price_id: string | null;
          stripe_annual_price_id: string | null;
          audience_gender: string | null;
          age_range_text: string | null;
          schedule: Json | null;
          schedule_timezone: string | null;
          schedule_notes: string | null;
          track_selection_mode: string;
          track_selection_count: number;
          track_switch_policy: string;
          track_switch_allow_all: boolean;
          tags: string[] | null;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["programs"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["programs"]["Row"]>;
        Relationships: [];
      };
      program_lifecycle_operations: {
        Row: {
          id: string;
          program_id: string;
          actor_profile_id: string;
          action: string;
          status: string;
          plan: Json;
          completed_steps: string[];
          lease_until: string | null;
          last_error: string | null;
          notifications_sent_at: string | null;
          created_at: string;
          completed_at: string | null;
        };
        Insert: Partial<Database["public"]["Tables"]["program_lifecycle_operations"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_lifecycle_operations"]["Row"]>;
        Relationships: [];
      };
      profiles: {
        Row: {
          id: string;
          full_name: string | null;
          email: string | null;
          phone_number: string | null;
          avatar_url: string | null;
          teacher_credentials: string | null;
          teacher_whatsapp_number: string | null;
          age: string | null;
          gender: string | null;
          account_type: string | null;
          global_role: string | null;
          date_of_birth: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["profiles"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["profiles"]["Row"]>;
        Relationships: [];
      };
      mosque_memberships: {
        Row: {
          id: string;
          mosque_id: string;
          profile_id: string;
          role: string;
          status: string;
          teacher_approval_status: string | null;
          teacher_approval_reviewed_by: string | null;
          teacher_approval_reviewed_at: string | null;
          can_create_programs: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["mosque_memberships"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["mosque_memberships"]["Row"]>;
        Relationships: [];
      };
      program_teachers: {
        Row: {
          id: string;
          program_id: string;
          teacher_profile_id: string | null;
          role: string;
          can_manage_finances: boolean;
          can_view_student_records: boolean;
          can_manage_enrollments: boolean;
          can_view_applications: boolean;
          can_decide_applications: boolean;
          can_edit_class: boolean;
          can_announce: boolean;
          can_send_direct_invitations: boolean;
          invite_code: string | null;
          invite_code_created_at: string | null;
          created_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["program_teachers"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_teachers"]["Row"]>;
        Relationships: [];
      };
      program_instructor_events: {
        Row: {
          id: string;
          program_id: string;
          assignment_id: string | null;
          teacher_profile_id: string | null;
          event_type: string;
          departure_kind: string | null;
          actor_profile_id: string | null;
          actor_display_name: string | null;
          created_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["program_instructor_events"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_instructor_events"]["Row"]>;
        Relationships: [];
      };
      teacher_notification_state: {
        Row: {
          id: string;
          user_id: string;
          notification_key: string;
          seen_at: string | null;
          dismissed_at: string | null;
          created_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["teacher_notification_state"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["teacher_notification_state"]["Row"]>;
        Relationships: [];
      };
      push_subscriptions: {
        Row: {
          id: string;
          profile_id: string;
          endpoint: string;
          p256dh: string;
          auth: string;
          user_agent: string | null;
          created_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["push_subscriptions"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["push_subscriptions"]["Row"]>;
        Relationships: [];
      };
      mosque_user_activity_daily: {
        Row: {
          mosque_id: string;
          profile_id: string;
          activity_date: string;
          first_seen_at: string;
          last_seen_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["mosque_user_activity_daily"]["Row"]> & { mosque_id: string; profile_id: string };
        Update: Partial<Database["public"]["Tables"]["mosque_user_activity_daily"]["Row"]>;
        Relationships: [];
      };
      notification_delivery_preferences: {
        Row: {
          profile_id: string;
          category: string;
          push_enabled: boolean;
          email_enabled: boolean;
          updated_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["notification_delivery_preferences"]["Row"]> & { profile_id: string; category: string };
        Update: Partial<Database["public"]["Tables"]["notification_delivery_preferences"]["Row"]>;
        Relationships: [];
      };
      system_error_logs: {
        Row: {
          id: string;
          source: string;
          message: string;
          context: Json | null;
          created_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["system_error_logs"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["system_error_logs"]["Row"]>;
        Relationships: [];
      };
      enrollment_requests: {
        Row: {
          id: string;
          mosque_id: string;
          program_id: string;
          student_profile_id: string;
          parent_profile_id: string | null;
          program_track_id: string | null;
          status: string;
          requested_at: string;
          reviewed_by: string | null;
          reviewed_at: string | null;
          review_note: string | null;
          payment_type: string;
          approved_price_monthly_cents: number | null;
          approved_price_annual_cents: number | null;
          payment_bypassed: boolean;
          payment_bypass_external: boolean;
          decision_note: string | null;
          payment_terms_id: string | null;
          admission_completed_at: string | null;
          student_dismissed_at: string | null;
          teacher_dismissed_at: string | null;
          admission_source: string;
          source_student_invite_id: string | null;
        };
        Insert: Partial<Database["public"]["Tables"]["enrollment_requests"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["enrollment_requests"]["Row"]>;
        Relationships: [];
      };
      program_payment_terms: {
        Row: {
          returning_enrollment_id?: string | null;
          return_context?: Json | null;
          section_reserved_until?: string | null;
          opening_tuition: Json | null;
          opening_checkout_quote: Json | null;
          id: string;
          mosque_id: string;
          program_id: string;
          enrollment_request_id: string | null;
          enrollment_id: string | null;
          student_profile_id: string;
          parent_profile_id: string | null;
          payment_type: string;
          amount_cents: number | null;
          currency: string;
          billing_months: number | null;
          billing_start_behavior: string;
          billing_end_behavior: string;
          monthly_billing_anchor: string;
          monthly_billing_timezone: string | null;
          program_start_date_snapshot: string | null;
          program_end_date_snapshot: string | null;
          status: string;
          stripe_customer_id: string | null;
          stripe_checkout_session_id: string | null;
          stripe_subscription_id: string | null;
          stripe_subscription_schedule_id: string | null;
          stripe_invoice_id: string | null;
          stripe_payment_intent_id: string | null;
          current_period_start: string | null;
          current_period_end: string | null;
          approved_by: string | null;
          approved_at: string | null;
          superseded_by_payment_terms_id: string | null;
          internal_note: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["program_payment_terms"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_payment_terms"]["Row"]>;
        Relationships: [];
      };
      withdrawal_requests: {
        Row: {
          id: string;
          mosque_id: string;
          program_id: string;
          enrollment_id: string | null;
          student_profile_id: string;
          parent_profile_id: string | null;
          requested_by: string;
          status: string;
          requested_at: string;
          reviewed_by: string | null;
          reviewed_at: string | null;
          reason: string | null;
          understands_no_refund: boolean;
          understands_immediate_exit: boolean;
          decision_note: string | null;
          teacher_dismissed_at: string | null;
          student_dismissed_at: string | null;
        };
        Insert: Partial<Database["public"]["Tables"]["withdrawal_requests"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["withdrawal_requests"]["Row"]>;
        Relationships: [];
      };
      program_announcements: {
        Row: {
          id: string;
          program_id: string;
          author_profile_id: string;
          message: string;
          attachments: Json;
          target_program_track_ids: string[];
          deleted_at: string | null;
          deleted_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["program_announcements"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_announcements"]["Row"]>;
        Relationships: [];
      };
      program_announcement_receipts: {
        Row: {
          id: string;
          announcement_id: string;
          profile_id: string;
          read_at: string | null;
          dismissed_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["program_announcement_receipts"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_announcement_receipts"]["Row"]>;
        Relationships: [];
      };
      enrollment_request_tracks: {
        Row: {
          enrollment_request_id: string;
          program_track_id: string;
          created_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["enrollment_request_tracks"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["enrollment_request_tracks"]["Row"]>;
        Relationships: [];
      };
      program_student_notes: {
        Row: {
          id: string;
          mosque_id: string;
          program_id: string;
          student_profile_id: string;
          recipient_profile_id: string;
          parent_profile_id: string | null;
          author_profile_id: string;
          message: string;
          attachments: Json;
          category: string;
          seen_at: string | null;
          seen_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["program_student_notes"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_student_notes"]["Row"]>;
        Relationships: [];
      };
      program_session_cancellations: {
        Row: {
          id: string;
          program_id: string;
          session_date: string;
          start_time: string;
          end_time: string | null;
          cancelled_by: string | null;
          announcement_id: string | null;
          note: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["program_session_cancellations"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_session_cancellations"]["Row"]>;
        Relationships: [];
      };
      program_subscriptions: {
        Row: {
          id: string;
          mosque_id: string | null;
          program_id: string | null;
          student_profile_id: string | null;
          parent_profile_id: string | null;
          program_track_id: string | null;
          enrollment_request_id: string | null;
          payment_terms_id: string | null;
          stripe_account_id: string | null;
          stripe_customer_id: string | null;
          stripe_subscription_id: string | null;
          stripe_subscription_schedule_id: string | null;
          stripe_checkout_session_id: string | null;
          stripe_price_id: string | null;
          payment_type: string;
          amount_cents: number | null;
          billing_months: number | null;
          currency: string;
          status: string;
          current_period_start: string | null;
          current_period_end: string | null;
          cancel_at_period_end: boolean;
          payment_paused: boolean;
          payment_paused_until: string | null;
          payment_waived: boolean;
          payment_waived_reason: string | null;
          payment_waived_at: string | null;
          ended_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["program_subscriptions"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_subscriptions"]["Row"]>;
        Relationships: [];
      };
      program_finance_audit_events: {
        Row: {
          id: string;
          program_id: string;
          student_profile_id: string | null;
          actor_profile_id: string | null;
          event_type: string;
          summary: string;
          metadata: Json;
          created_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["program_finance_audit_events"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_finance_audit_events"]["Row"]>;
        Relationships: [];
      };
      program_payments: {
        Row: {
          id: string;
          mosque_id: string | null;
          program_id: string | null;
          program_subscription_id: string | null;
          payment_terms_id: string | null;
          student_profile_id: string | null;
          parent_profile_id: string | null;
          stripe_charge_id: string | null;
          stripe_payment_intent_id: string | null;
          stripe_invoice_id: string | null;
          amount_cents: number;
          currency: string;
          paid_at: string;
          receipt_url: string | null;
          tax_receipt_status: string;
          tax_receipt_eligible_amount_cents: number | null;
          tax_receipt_number: string | null;
          tax_receipt_issued_at: string | null;
          tax_receipt_issued_by: string | null;
          tax_receipt_note: string | null;
          created_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["program_payments"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_payments"]["Row"]>;
        Relationships: [];
      };
      program_details: {
        Row: {
          program_id: string;
          learning_intro: string | null;
          learning_title: string;
          requirements_text: string | null;
          what_to_bring_text: string | null;
          policies_text: string | null;
          topics_intro: string | null;
          instructor_display_name: string | null;
          instructor_credentials: string | null;
          instructor_contact_phone: string | null;
          cover_director_visibility: string;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["program_details"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_details"]["Row"]>;
        Relationships: [];
      };
      program_outcomes: {
        Row: {
          id: string;
          program_id: string;
          sort_order: number;
          text: string;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["program_outcomes"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_outcomes"]["Row"]>;
        Relationships: [];
      };
      program_faqs: {
        Row: {
          id: string;
          program_id: string;
          sort_order: number;
          question: string;
          answer: string;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["program_faqs"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_faqs"]["Row"]>;
        Relationships: [];
      };
      program_subscription_tracks: {
        Row: {
          program_subscription_id: string;
          program_track_id: string;
          created_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["program_subscription_tracks"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_subscription_tracks"]["Row"]>;
        Relationships: [];
      };
      program_tracks: {
        Row: {
          id: string;
          program_id: string;
          name: string;
          description: string | null;
          schedule: Json | null;
          gender_override: string | null;
          age_min: number | null;
          age_max: number | null;
          location: string | null;
          room: string | null;
          capacity: number | null;
          pricing_override_enabled: boolean;
          price_monthly_cents: number | null;
          price_annual_cents: number | null;
          eligibility_comment: string | null;
          sort_order: number;
          is_active: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["program_tracks"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_tracks"]["Row"]>;
        Relationships: [];
      };
      program_track_transfer_rules: {
        Row: {
          id: string;
          program_id: string;
          from_track_id: string;
          to_track_id: string;
          created_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["program_track_transfer_rules"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_track_transfer_rules"]["Row"]>;
        Relationships: [];
      };
      program_track_switch_requests: {
        Row: {
          change_details?: Json | null;
          effective_at?: string | null;
          recipient_profile_id?: string | null;
          lease_until?: string | null;
          notifications_sent_at?: string | null;
          staff_response_notified_key?: string | null;
          staff_response_deliveries?: Json;
          staff_response_lease_until?: string | null;
          id: string;
          program_id: string;
          enrollment_id: string;
          student_profile_id: string;
          from_track_ids: string[];
          to_track_ids: string[];
          status: string;
          requested_by: string | null;
          requested_at: string;
          decided_at: string | null;
          decided_by: string | null;
          decision_note: string | null;
        };
        Insert: Partial<Database["public"]["Tables"]["program_track_switch_requests"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_track_switch_requests"]["Row"]>;
        Relationships: [];
      };
      program_student_invites: {
        Row: {
          id: string;
          program_id: string;
          invite_code: string;
          invite_code_created_at: string;
          comment: string | null;
          payment_bypassed: boolean;
          payment_bypass_external: boolean;
          payment_type: string;
          custom_price_monthly_cents: number | null;
          custom_price_annual_cents: number | null;
          program_track_id: string | null;
          max_students: number;
          expires_at: string | null;
          bypass_eligibility: boolean;
          revoked_at: string | null;
          selected_student_profile_ids: string[];
          claimed_by_profile_id: string | null;
          claimed_at: string | null;
          created_by: string | null;
          created_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["program_student_invites"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_student_invites"]["Row"]>;
        Relationships: [];
      };
      program_content_sections: {
        Row: {
          id: string;
          program_id: string;
          sort_order: number;
          title: string;
          description: string | null;
          duration_text: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["program_content_sections"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_content_sections"]["Row"]>;
        Relationships: [];
      };
      program_media: {
        Row: {
          id: string;
          program_id: string;
          sort_order: number;
          media_type: string;
          url: string;
          thumbnail_url: string | null;
          title: string | null;
          caption: string | null;
          alt_text: string | null;
          short_label: string | null;
          is_featured: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["program_media"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_media"]["Row"]>;
        Relationships: [];
      };
      parent_child_links: {
        Row: {
          id: string;
          parent_profile_id: string;
          child_profile_id: string;
          mosque_id: string;
          created_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["parent_child_links"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["parent_child_links"]["Row"]>;
        Relationships: [];
      };
      enrollments: {
        Row: {
          id: string;
          program_id: string;
          student_profile_id: string;
          program_track_id: string | null;
          status: string;
          created_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["enrollments"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["enrollments"]["Row"]>;
        Relationships: [];
      };
      program_sessions: {
        Row: {
          id: string;
          program_id: string;
          program_track_id: string | null;
          session_date: string | null;
          day_of_week: string | null;
          start_time: string;
          end_time: string | null;
          title: string | null;
          location: string | null;
          room: string | null;
          notes: string | null;
          capacity: number | null;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["program_sessions"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_sessions"]["Row"]>;
        Relationships: [];
      };
      program_track_sessions: {
        Row: {
          program_track_id: string;
          program_session_id: string;
          created_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["program_track_sessions"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_track_sessions"]["Row"]>;
        Relationships: [];
      };
      program_attendance_records: {
        Row: {
          id: string;
          program_id: string;
          program_session_id: string | null;
          enrollment_id: string | null;
          student_profile_id: string;
          session_date: string;
          day_of_week: string | null;
          start_time: string;
          end_time: string | null;
          status: string;
          absence_reason: string | null;
          marked_by: string | null;
          marked_at: string;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["program_attendance_records"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["program_attendance_records"]["Row"]>;
        Relationships: [];
      };
      enrollment_tracks: {
        Row: {
          enrollment_id: string;
          program_track_id: string;
          created_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["enrollment_tracks"]["Row"]>;
        Update: Partial<Database["public"]["Tables"]["enrollment_tracks"]["Row"]>;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      finish_student_enrollment: {
        Args: { p_program_id: string; p_student_id: string; p_actor_id: string; p_enrollment_id: string; p_subscription_id: string | null; p_terms_id: string | null; p_request_terms_id: string | null; p_cancelled_ids: string[]; p_checkout_ids: string[]; p_message: string; p_apply?: boolean };
        Returns: boolean;
      };
      save_application_payment_terms: { Args: { p_terms: Json; p_mode: string; p_expected_terms_id: string | null }; Returns: Json };
      begin_month_tuition_change: { Args: { p_program_id: string; p_student_id: string; p_actor_id: string; p_change: Json; p_reason: string }; Returns: Json };
      claim_month_tuition_change: { Args: { p_id: string }; Returns: boolean };
      set_registration_month_tuition: { Args: { p_request_id: string; p_actor_id: string; p_terms_id: string; p_quote_id: string | null; p_opening: Json }; Returns: boolean };
      cancel_application_registration: { Args: { p_request_id: string; p_actor_id: string; p_family: boolean; p_expected_terms_id: string | null; p_expected_quote_id: string | null; p_reason?: string | null }; Returns: boolean };
      claim_opening_checkout: { Args: { p_terms_id: string; p_previous_quote_id: string | null; p_quote: Json; p_replace_existing?: boolean }; Returns: Json };
      record_opening_checkout: { Args: { p_terms_id: string; p_quote_id: string; p_session_id: string; p_price_id: string; p_subscription: Json }; Returns: boolean };
      get_admin_notification_counts: { Args: { p_slug: string }; Returns: Json };
      mark_admin_notifications_read: { Args: { p_slug: string }; Returns: number };
      get_admin_notification_feed: { Args: { p_slug: string; p_filter?: string; p_before?: string; p_before_key?: string; p_limit?: number }; Returns: Json };
      claim_cycle_adjustment: { Args: { p_id: string }; Returns: boolean };
      claim_enrollment_completion_reminder: { Args: { p_request_id: string; p_recipient_id: string; p_actor_id: string }; Returns: string | null };
      begin_subscription_payment_method_update: { Args: { p_subscription_id: string; p_actor_id: string }; Returns: string | null };
      claim_subscription_payment_method_update: { Args: { p_subscription_id: string; p_operation_id: string; p_session_id: string }; Returns: boolean };
      claim_invoice_payment_reminder: {
        Args: { p_program_id: string; p_invoice_id: string; p_student_id: string; p_recipient_id: string; p_actor_id: string };
        Returns: string | null;
      };
      resolve_public_program_link: {
        Args: { p_mosque_slug: string; p_reference: string };
        Returns: { program_id: string; canonical_slug: string }[];
      };
      get_program_withdrawals: {
        Args: { p_program_id: string; p_reviewed?: boolean; p_offset?: number; p_request_id?: string };
        Returns: Json;
      };
      get_class_action_counts: {
        Args: { p_slug: string };
        Returns: Json;
      };
      get_notification_counts: {
        Args: { p_slug: string; p_audience: string };
        Returns: Json;
      };
      begin_program_lifecycle_operation: {
        Args: { p_program_id: string; p_actor: string; p_plan: Json };
        Returns: string;
      };
      finish_program_lifecycle_operation: {
        Args: { p_operation_id: string };
        Returns: undefined;
      };
      finalize_ended_classes: { Args: Record<string, never>; Returns: undefined };
      create_parent_child_profile: {
        Args: {
          child_full_name: string;
          child_gender: string;
          child_date_of_birth: string;
          child_mosque_slug: string;
        };
        Returns: string;
      };
      update_parent_child_profile: {
        Args: {
          child_profile_id: string;
          child_full_name: string;
          child_gender: string;
          child_date_of_birth: string;
          child_mosque_slug: string;
        };
        Returns: void;
      };
      update_enrollment_track_selection: {
        Args: {
          target_enrollment_id: string;
          selected_track_ids: string[];
        };
        Returns: void;
      };
      approve_track_switch_request: {
        Args: {
          target_request_id: string;
          decision_note_text?: string | null;
        };
        Returns: void;
      };
      reject_track_switch_request: {
        Args: {
          target_request_id: string;
          decision_note_text?: string | null;
        };
        Returns: void;
      };
      request_program_withdrawal: {
        Args: {
          target_program_id: string;
          target_student_profile_id: string;
          withdrawal_reason?: string | null;
          understands_no_refund?: boolean;
          understands_immediate_exit?: boolean;
        };
        Returns: string;
      };
      complete_oauth_profile: {
        Args: {
          signup_account_type: string;
          signup_full_name: string;
          signup_phone: string;
          signup_gender: string;
          signup_date_of_birth: string | null;
          signup_mosque_slug: string;
        };
        Returns: void;
      };
      has_mosque_role: {
        Args: { check_mosque_id: string; allowed_roles: string[]; check_profile_id?: string };
        Returns: boolean;
      };
      admin_assign_class_instructor: {
        Args: { p_program_id: string; p_teacher_id: string; p_actor_id: string; p_permissions: Json };
        Returns: Json;
      };
      enrollment_departure_ready: { Args: Record<string,never>; Returns: number };
      is_program_teacher: {
        Args: { check_program_id: string; check_profile_id?: string };
        Returns: boolean;
      };
      can_manage_program: {
        Args: { check_program_id: string; check_profile_id?: string };
        Returns: boolean;
      };
      can_manage_program_finances: {
        Args: { check_program_id: string; check_profile_id?: string };
        Returns: boolean;
      };
      can_view_program_student_records: {
        Args: { check_program_id: string; check_profile_id?: string };
        Returns: boolean;
      };
      can_manage_program_enrollments: {
        Args: { check_program_id: string; check_profile_id?: string };
        Returns: boolean;
      };
      is_platform_admin: {
        Args: { check_profile_id?: string };
        Returns: boolean;
      };
      record_mosque_user_activity: {
        Args: { p_slug: string };
        Returns: void;
      };
      get_admin_masjid_usage: {
        Args: { p_slug: string; p_days?: number };
        Returns: Json;
      };
      is_program_director: {
        Args: { check_program_id: string; check_profile_id?: string };
        Returns: boolean;
      };
      approve_teacher_membership: {
        Args: { target_membership_id: string; target_status: string };
        Returns: void;
      };
      claim_program_instructor_code: {
        Args: { invite: string };
        Returns: string;
      };
      lookup_program_instructor_code: {
        Args: { invite: string };
        Returns: Array<{ program_id: string; title: string; director_name: string }>;
      };
      claim_program_student_invite_code: {
        Args: { invite: string; target_student_profile_id?: string };
        Returns: string;
      };
      lookup_program_student_invite_code: {
        Args: { invite: string };
        Returns: Array<{
          invite_id: string;
          program_id: string;
          program_track_id: string | null;
          title: string;
          track_name: string;
          director_name: string;
          teacher_comment: string | null;
          max_students: number;
          expires_at: string | null;
          bypass_eligibility: boolean;
          payment_bypassed: boolean;
          payment_type: string;
          price_cents: number | null;
        }>;
      };
      can_send_program_direct_invitations: {
        Args: { check_program_id: string; check_profile_id?: string };
        Returns: boolean;
      };
      can_view_program_applications: {
        Args: { check_program_id: string; check_profile_id?: string };
        Returns: boolean;
      };
      can_decide_program_applications: {
        Args: { check_program_id: string; check_profile_id?: string };
        Returns: boolean;
      };
      can_edit_program_details: {
        Args: { check_program_id: string; check_profile_id?: string };
        Returns: boolean;
      };
      is_program_billing_policy_locked: {
        Args: { check_program_id: string };
        Returns: boolean;
      };
      can_announce_program: {
        Args: { check_program_id: string; check_profile_id?: string };
        Returns: boolean;
      };
      resign_program_instructor: {
        Args: { target_program_id: string };
        Returns: void;
      };
      remove_program_instructor: {
        Args: { p_program_id: string; p_assignment_id: string; p_actor_profile_id: string; p_expected_teacher_id: string | null };
        Returns: boolean;
      };
      mark_program_student_notes_seen: {
        Args: { note_ids: string[] };
        Returns: void;
      };
      get_program_detail_snapshot: {
        Args: { p_slug: string; p_program_id: string; p_section: string };
        Returns: Json;
      };
      get_teacher_programs_snapshot: {
        Args: { p_slug: string };
        Returns: Json;
      };
      get_admin_programs_snapshot: {
        Args: { p_slug: string };
        Returns: Json;
      };
      get_mosque_programs_snapshot: {
        Args: { p_slug: string };
        Returns: Json;
      };
      get_student_enrollments_snapshot: {
        Args: { p_slug: string };
        Returns: Json;
      };
      get_applicant_applications_snapshot: {
        Args: { p_slug: string };
        Returns: Json;
      };
      get_teacher_inbox_snapshot: {
        Args: { p_slug: string; p_selected_program_id?: string | null };
        Returns: Json;
      };
      get_student_inbox_snapshot: {
        Args: { p_slug: string };
        Returns: Json;
      };
      get_teacher_roster_snapshot: {
        Args: { p_slug: string; p_program_id: string };
        Returns: Json;
      };
      get_program_applications_snapshot: {
        Args: { p_slug: string; p_program_id: string };
        Returns: Json;
      };
      get_program_finances_snapshot: {
        Args: { p_slug: string; p_program_id: string };
        Returns: Json;
      };
      get_program_finance_analytics: {
        Args: { p_program_id: string };
        Returns: Json;
      };
      get_program_finance_overview: {
        Args: { p_program_id: string };
        Returns: Json;
      };
      get_program_finance_transactions: {
        Args: { p_program_id: string; p_search?: string; p_offset?: number; p_limit?: number; p_month?: string | null };
        Returns: Json;
      };
      get_teacher_announcements_snapshot: {
        Args: { p_slug: string; p_program_id: string };
        Returns: Json;
      };
      get_program_staff_snapshot: {
        Args: { p_program_id: string };
        Returns: Json;
      };
      get_admin_members_snapshot: {
        Args: { p_slug: string };
        Returns: Json;
      };
      get_admin_teacher_requests_snapshot: {
        Args: { p_slug: string };
        Returns: Json;
      };
      get_program_apply_snapshot: {
        Args: { p_slug: string; p_program_id: string };
        Returns: Json;
      };
      get_registration_confirmation_snapshot: {
        Args: { p_slug: string; p_request_id: string };
        Returns: Json;
      };
      get_student_schedule_options_snapshot: {
        Args: { p_slug: string; p_program_id: string };
        Returns: Json;
      };
      get_student_withdrawal_options_snapshot: {
        Args: { p_slug: string; p_program_id: string };
        Returns: Json;
      };
      get_teacher_student_notes_snapshot: {
        Args: { p_slug: string; p_program_id: string; p_student_id: string };
        Returns: Json;
      };
      get_program_create_defaults_snapshot: {
        Args: { p_slug: string };
        Returns: Json;
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};

