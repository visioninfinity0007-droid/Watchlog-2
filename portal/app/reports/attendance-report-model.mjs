export const attendanceKinds={attendance_system:"Approved attendance system",approved_manual_register:"Approved manual attendance register"};
const count=n=>Number.isSafeInteger(n)&&n>=0&&n<=100000;
export const validAttendanceCounts=(s,p,a,u)=>[s,p,a,u].every(count)&&s===p+a+u;
export const attendanceReference=s=>typeof s==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
export function attendanceReportLines(snapshot,site){
 const p=snapshot?.payload;
 if(!p||!Object.hasOwn(p,"staff_attendance"))return [];
 const b=p.staff_attendance,unknown=["Staff attendance records were not confirmed when this report was saved."];
 if(!b||b.schema!=="staff-attendance-report-v1"||b.site_id!==site||b.date!==snapshot.report_date||b.date!==p.meta?.date||(snapshot.site_id!=null&&snapshot.site_id!==site)||(p.meta?.site_id!=null&&p.meta.site_id!==site)||!Object.hasOwn(attendanceKinds,b.source_kind)||!Number.isSafeInteger(b.source_revision)||b.source_revision<1||!Number.isSafeInteger(b.revision)||b.revision<1||!validAttendanceCounts(b.scheduled,b.confirmed_present,b.confirmed_absent,b.unresolved)||b.status!==(b.unresolved===0?"reconciled":"incomplete"))return unknown;
 return [attendanceKinds[b.source_kind]+" - "+(b.status==="reconciled"?"Reconciled":"Incomplete"),"Scheduled staff records: "+b.scheduled,"Source-confirmed present: "+b.confirmed_present,"Source-confirmed absent: "+b.confirmed_absent,"Unresolved staff records: "+b.unresolved,"Source revision "+b.source_revision+"; attendance revision "+b.revision+".","Source-supplied records only, not camera observations, unique visitors or staff productivity."];
}
export function validAttendanceDay(d,site,date){
 if(!d||d.site_id!==site||d.date!==date||!Number.isSafeInteger(d.source_revision)||d.source_revision<0||typeof d.source_enabled!=="boolean"||typeof d.can_approve!=="boolean"||typeof d.can_record!=="boolean"||!d.attendance||d.attendance.schema!=="staff-attendance-report-v1"||d.attendance.site_id!==site||d.attendance.date!==date)return false;
 if(d.source_enabled&&(!Object.hasOwn(attendanceKinds,d.source_kind)||d.source_revision<1||typeof d.valid_from!=="string"))return false;
 if(d.can_record&&!d.source_enabled)return false;
 if(d.attendance.status==="not_confirmed")return true;
 return attendanceReportLines({site_id:site,report_date:date,payload:{meta:{site_id:site,date},staff_attendance:d.attendance}},site).length>1;
}
