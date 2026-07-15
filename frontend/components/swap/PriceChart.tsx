"use client";
import { useQuery } from "@tanstack/react-query";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import { getSwapHistory } from "@/lib/api";

export function PriceChart({
  poolAddress,
  projectTokenIsToken0,
}: {
  poolAddress?: `0x${string}`;
  projectTokenIsToken0: boolean;
}) {
  const { data } = useQuery({
    queryKey: ["swapHistory", poolAddress, projectTokenIsToken0],
    queryFn: () => getSwapHistory(poolAddress!, projectTokenIsToken0),
    enabled: !!poolAddress,
    refetchInterval: 15000,
  });

  if (!poolAddress) return <div className="h-56 flex items-center justify-center text-muted text-sm">No pool yet</div>;
  if (!data || data.length === 0) return <div className="h-56 flex items-center justify-center text-muted text-sm">No trades yet</div>;

  return (
    <ResponsiveContainer width="100%" height={224}>
      <LineChart data={data}>
        <XAxis dataKey="timestamp" hide />
        <YAxis domain={["auto", "auto"]} hide />
        <Tooltip
          contentStyle={{ background: "#0e2415", border: "1px solid rgba(230,184,63,0.18)" }}
          labelFormatter={(v) => new Date(v).toLocaleString()}
        />
        <Line type="monotone" dataKey="price" stroke="#e6b83f" dot={false} strokeWidth={2} />
      </LineChart>
    </ResponsiveContainer>
  );
}
