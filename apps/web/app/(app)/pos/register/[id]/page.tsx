"use client";

import { useParams } from "next/navigation";
import { Register } from "../../../../../components/pos/register";

export default function RegisterPage() {
  const { id } = useParams<{ id: string }>();
  return <Register sessionId={id} />;
}
