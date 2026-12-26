/** Readable copy for the API's payment-readiness and go-live refusals. */
export const GO_LIVE_REASON_MESSAGES: Readonly<Record<string, string>> = {
  payment_provider_required:
    "Connect a payment method in Payment settings before selling paid plans. Free plans work without it.",
  course_lessons_required: "Add a lesson and make it live before going live.",
  download_files_required: "Add a file and make it live before going live.",
  scorm_package_required: "Upload the SCORM package before making this lesson live.",
};

export function goLiveErrorMessage(reason: string | null | undefined): string | null {
  return (reason && GO_LIVE_REASON_MESSAGES[reason]) || null;
}
