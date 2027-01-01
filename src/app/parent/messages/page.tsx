"use client";

import { Messages } from "@/components/messages";
import { useSelectedChild } from "../selected-child";

export default function ParentMessagesPage() {
  const { selectedStudentId, setSelectedStudentId } = useSelectedChild();
  return <Messages key={selectedStudentId} studentId={selectedStudentId} onPickChild={setSelectedStudentId} />;
}
