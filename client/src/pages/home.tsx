import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/lib/queryClient";
import type { Transcription } from "@shared/schema";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { useLocation } from "wouter";
import {
  Link2,
  FileText,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ChevronRight,
  Mic,
} from "lucide-react";

function getPlatformLabel(url: string): string {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    if (hostname.includes("youtube") || hostname.includes("youtu.be")) return "YouTube";
    if (hostname.includes("instagram")) return "Instagram";
    if (hostname.includes("tiktok")) return "TikTok";
    if (hostname.includes("facebook") || hostname.includes("fb.watch")) return "Facebook";
    if (hostname.includes("vimeo")) return "Vimeo";
    if (hostname.includes("twitter") || hostname.includes("x.com")) return "X";
    if (hostname.includes("reddit")) return "Reddit";
    if (hostname.includes("twitch")) return "Twitch";
    if (hostname.includes("soundcloud")) return "SoundCloud";
    return hostname.replace("www.", "").split(".")[0];
  } catch {
    return "Video";
  }
}

function StatusIndicator({ status }: { status: string }) {
  switch (status) {
    case "completed":
      return <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0" />;
    case "downloading":
    case "processing":
    case "transcribing":
      return <Loader2 className="w-5 h-5 text-muted-foreground animate-spin shrink-0" />;
    case "failed":
      return <AlertCircle className="w-5 h-5 text-destructive shrink-0" />;
    default:
      return <Loader2 className="w-5 h-5 text-muted-foreground shrink-0" />;
  }
}

function statusLabel(status: string): string {
  switch (status) {
    case "completed": return "Completed";
    case "downloading": return "Fetching audio...";
    case "processing": return "Processing...";
    case "transcribing": return "Transcribing...";
    case "failed": return "Failed";
    default: return "Pending";
  }
}

function TranscriptionRow({
  item,
  onDelete,
}: {
  item: Transcription;
  onDelete: () => void;
}) {
  const [, navigate] = useLocation();

  return (
    <div
      data-testid={`card-transcription-${item.id}`}
      className="flex items-center gap-4 px-5 py-4 hover-elevate active-elevate-2 cursor-pointer border-b border-border last:border-b-0"
      onClick={() => navigate(`/transcription/${item.id}`)}
    >
      <div className="w-10 h-10 rounded-md bg-muted flex items-center justify-center shrink-0">
        <FileText className="w-5 h-5 text-muted-foreground" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="font-medium text-sm truncate" data-testid={`text-title-${item.id}`}>
          {item.title || "Untitled Video"}
        </p>
        <div className="flex items-center gap-2 mt-0.5 flex-wrap">
          <span className="text-xs text-muted-foreground">
            {getPlatformLabel(item.url)}
          </span>
          <span className="text-xs text-muted-foreground">
            {new Date(item.createdAt).toLocaleDateString("en-US", {
              month: "short",
              day: "numeric",
            })}
          </span>
          {item.status !== "completed" && (
            <span className="text-xs text-muted-foreground">
              {statusLabel(item.status)}
            </span>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <StatusIndicator status={item.status} />
        <Button
          size="icon"
          variant="ghost"
          data-testid={`button-delete-${item.id}`}
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
        >
          <Trash2 className="w-4 h-4" />
        </Button>
        <ChevronRight className="w-4 h-4 text-muted-foreground" />
      </div>
    </div>
  );
}

export default function Home() {
  const [url, setUrl] = useState("");
  const [, navigate] = useLocation();
  const { toast } = useToast();

  const { data: transcriptions = [], isLoading } = useQuery<Transcription[]>({
    queryKey: ["/api/transcriptions"],
    refetchInterval: 3000,
  });

  const submitMutation = useMutation({
    mutationFn: async (videoUrl: string) => {
      const res = await apiRequest("POST", "/api/transcriptions", { url: videoUrl });
      return res.json();
    },
    onSuccess: (data: Transcription) => {
      setUrl("");
      queryClient.invalidateQueries({ queryKey: ["/api/transcriptions"] });
      toast({ title: "Transcription started" });
      navigate(`/transcription/${data.id}`);
    },
    onError: (err: Error) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/transcriptions/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/transcriptions"] });
      toast({ title: "Deleted" });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    submitMutation.mutate(url.trim());
  };

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-50 bg-background/80 backdrop-blur-xl border-b border-border">
        <div className="max-w-2xl mx-auto px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-primary flex items-center justify-center">
              <Mic className="w-5 h-5 text-primary-foreground" />
            </div>
            <h1 className="text-xl font-semibold tracking-tight">Transcribely</h1>
          </div>
        </div>
      </header>

      <div className="max-w-2xl mx-auto px-5 pt-6 pb-4">
        <form
          onSubmit={handleSubmit}
          className="flex items-center gap-3 flex-wrap"
          data-testid="form-submit-url"
        >
          <div className="relative flex-1 min-w-[200px]">
            <Link2 className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input
              data-testid="input-video-url"
              type="url"
              placeholder="Paste a video link..."
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              className="pl-10 bg-muted/50"
              required
            />
          </div>
          <Button
            type="submit"
            disabled={submitMutation.isPending || !url.trim()}
            data-testid="button-transcribe"
          >
            {submitMutation.isPending ? (
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
            ) : null}
            Transcribe
          </Button>
        </form>
      </div>

      <div className="max-w-2xl mx-auto px-5 pb-8">
        <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
          <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider px-1">
            History
          </h2>
          {transcriptions.length > 0 && (
            <Badge variant="secondary" className="text-xs">
              {transcriptions.length}
            </Badge>
          )}
        </div>

        <div className="rounded-xl border border-border bg-card overflow-visible">
          {isLoading ? (
            <div className="p-5 flex flex-col gap-4">
              {Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="flex items-center gap-4">
                  <Skeleton className="w-10 h-10 rounded-md" />
                  <div className="flex-1">
                    <Skeleton className="h-4 w-3/4 mb-2" />
                    <Skeleton className="h-3 w-1/3" />
                  </div>
                </div>
              ))}
            </div>
          ) : transcriptions.length === 0 ? (
            <div className="py-16 text-center">
              <div className="w-14 h-14 rounded-2xl bg-muted flex items-center justify-center mx-auto mb-4">
                <Mic className="w-7 h-7 text-muted-foreground" />
              </div>
              <p className="font-medium text-sm">No transcriptions yet</p>
              <p className="text-xs text-muted-foreground mt-1">
                Paste a video link above to get started
              </p>
            </div>
          ) : (
            transcriptions.map((item) => (
              <TranscriptionRow
                key={item.id}
                item={item}
                onDelete={() => deleteMutation.mutate(item.id)}
              />
            ))
          )}
        </div>
      </div>
    </div>
  );
}
