export const supportPortalFixture = {
  profile: {id:'parent',full_name:'Example Parent',email:'parent@example.test',phone_number:'+17805551234',account_type:'parent',gender:'female',date_of_birth:'1980-01-01'},
  tables: {
    mosques:[{id:'mosque',slug:'demo',name:'Demo Masjid',logo_url:null}],
    profiles:[{id:'parent',full_name:'Example Parent',email:'parent@example.test',phone_number:'+17805551234',account_type:'parent',gender:'female',date_of_birth:'1980-01-01'},{id:'child',full_name:'Example Child',account_type:'child'},{id:'teacher',full_name:'Example Teacher'}],
    mosque_memberships:[{mosque_id:'mosque',profile_id:'parent',role:'parent',status:'active'}],
    parent_child_links:[{id:'link',mosque_id:'mosque',parent_profile_id:'parent',child_profile_id:'child'}],
    programs:[{id:'11111111-1111-1111-1111-111111111111',public_slug:'quran-class',mosque_id:'mosque',title:'Quran Class',summary:'Weekly Quran lessons',teacher_profile_id:'teacher',director_profile_id:'teacher',publication_status:'published',lifecycle_status:'active',application_status:'accepting',is_active:true,is_paid:true,is_ongoing:true,price_monthly_cents:10000,accepting_applications:true,schedule:[{day:'Sunday',start:'10:00',end:'12:00'}],schedule_timezone:'America/Edmonton',location:'Main classroom',created_at:'2026-09-01T00:00:00Z'}],
    enrollments:[{id:'enrollment',program_id:'11111111-1111-1111-1111-111111111111',student_profile_id:'child',status:'active',created_at:'2026-11-01T00:00:00Z'}],
    enrollment_requests:[{id:'request',mosque_id:'mosque',program_id:'11111111-1111-1111-1111-111111111111',student_profile_id:'child',parent_profile_id:'parent',status:'approved',admission_completed_at:null,payment_bypassed:false,payment_bypass_external:false,payment_type:'monthly',requested_at:'2026-12-01T17:00:00Z',reviewed_at:'2026-12-01T18:00:00Z',approved_price_monthly_cents:10000,student_dismissed_at:null}],
    program_subscriptions:[{id:'subscription',program_id:'11111111-1111-1111-1111-111111111111',student_profile_id:'child',parent_profile_id:'parent',status:'past_due'}],
    program_payments:[{id:'payment',program_id:'11111111-1111-1111-1111-111111111111',student_profile_id:'child',amount_cents:10000,currency:'cad',paid_at:'2026-11-01T17:00:00Z'}],
    program_tracks:[],program_sessions:[],program_details:[],enrollment_tracks:[],enrollment_request_tracks:[],program_track_sessions:[],withdrawal_requests:[],teacher_notification_state:[],
    program_announcements:[],program_announcement_receipts:[],
    program_student_notes:[{id:'note',program_id:'11111111-1111-1111-1111-111111111111',student_profile_id:'child',recipient_profile_id:'parent',author_profile_id:'teacher',message:'Please review the homework.',created_at:'2026-12-01T17:00:00Z',seen_at:null}],
  }, publicDetails:{},
};
supportPortalFixture.publicDetails['11111111-1111-1111-1111-111111111111']={program:{...supportPortalFixture.tables.programs[0],teacher:supportPortalFixture.tables.profiles[2]},details:null,outcomes:[],contentSections:[],faqs:[],mediaItems:[],tracks:[],enrolledCount:1,enrolledCountByTrackId:{}};
