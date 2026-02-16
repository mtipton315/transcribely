import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/lib/queryClient";
import type { Transcription } from "@shared/schema";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { useLocation, useParams } from "wouter";
import {
  ArrowLeft,
  Copy,
  Download,
  Trash2,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Mic,
  ExternalLink,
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

export default function TranscriptionDetail() {
  const params = useParams<{ id: string }>();
  const id = parseInt(params.id || "0");
  const [, navigate] = useLocation();
  const { toast } = useToast();

  const { data: transcription, isLoading, isError } = useQuery<Transcription>({
    queryKey: ["/api/transcriptions", id],
    refetchInterval: (query) => {
      if (query.state.error) return false;
      const data = query.state.data as Transcription | undefined;
      if (data && (data.status === "completed" || data.status === "failed")) return false;
      return 2000;
    },
    retry: false,
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("DELETE", `/api/transcriptions/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/transcriptions"] });
      toast({ title: "Deleted" });
      navigate("/");
    },
  });

  const handleCopy = () => {
    if (transcription?.transcript) {
      navigator.clipboard.writeText(transcription.transcript);
      toast({ title: "Copied to clipboard" });
    }
  };

  const handleDownload = () => {
    if (transcription?.transcript) {
      const blob = new Blob([transcription.transcript], { type: "text/plain" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${transcription.title || "transcript"}.txt`;
      a.click();
      URL.revokeObjectURL(url);
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-background">
        <header className="sticky top-0 z-50 bg-background/80 backdrop-blur-xl border-b border-border">
          <div className="max-w-2xl mx-auto px-5 py-4 flex items-center gap-3">
            <Skeleton className="w-9 h-9 rounded-md" />
            <Skeleton className="h-5 w-48" />
          </div>
        </header>
        <div className="max-w-2xl mx-auto px-5 py-6">
          <Skeleton className="h-4 w-full mb-3" />
          <Skeleton className="h-4 w-5/6 mb-3" />
          <Skeleton className="h-4 w-4/6" />
        </div>
      </div>
    );
  }

  if (!transcription || isError) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center">
          <AlertCircle className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
          <p className="font-medium">Transcription not found</p>
          <Button variant="ghost" className="mt-4" onClick={() => navigate("/")} data-testid="button-go-back">
            <ArrowLeft className="w-4 h-4 mr-2" />
            Go back
          </Button>
        </div>
      </div>
    );
  }

  const isProcessing = ["downloading", "processing", "transcribing"].includes(transcription.status);

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-50 bg-background/80 backdrop-blur-xl border-b border-border">
        <div className="max-w-2xl mx-auto px-5 py-3 flex items-center justify-between gap-3">
          <Button variant="ghost" size="icon" onClick={() => navigate("/")} data-testid="button-back">
            <ArrowLeft className="w-5 h-5" />
          </Button>
          <div className="flex items-center gap-1">
            {transcription.status === "completed" && (
              <>
                <Button size="icon" variant="ghost" onClick={handleCopy} data-testid="button-copy">
                  <Copy className="w-4 h-4" />
                </Button>
                <Button size="icon" variant="ghost" onClick={handleDownload} data-testid="button-download">
                  <Download className="w-4 h-4" />
                </Button>
              </>
            )}
            <Button
              size="icon"
              variant="ghost"
              onClick={() => deleteMutation.mutate()}
              data-testid="button-delete"
            >
              <Trash2 className="w-4 h-4" />
            </Button>
          </div>
        </div>
      </header>

      <div className="max-w-2xl mx-auto px-5 py-6">
        <div className="mb-6">
          <h1 className="text-lg font-semibold leading-snug" data-testid="text-viewer-title">
            {transcription.title || "Untitled Video"}
          </h1>
          <div className="flex items-center gap-3 mt-2 flex-wrap">
            <span className="text-xs text-muted-foreground">
              {getPlatformLabel(transcription.url)}
            </span>
            <span className="text-xs text-muted-foreground">
              {new Date(transcription.createdAt).toLocaleDateString("en-US", {
                month: "short",
                day: "numeric",
                year: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </span>
            <a
              href={transcription.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs text-primary"
              data-testid="link-source"
            >
              Source <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        </div>

        {isProcessing && (
          <div className="rounded-xl border border-border bg-card p-8 text-center">
            <div className="relative inline-flex items-center justify-center mb-4">
              <Loader2 className="w-10 h-10 animate-spin text-primary" />
            </div>
            <p className="font-medium">
              {transcription.status === "downloading"
                ? "Fetching audio..."
                : transcription.status === "transcribing"
                ? "Transcribing audio..."
                : "Processing..."}
            </p>
            <p className="text-sm text-muted-foreground mt-1">
              This may take a minute depending on video length
            </p>
          </div>
        )}

        {transcription.status === "failed" && (
          <div className="rounded-xl border border-destructive/30 bg-card p-8 text-center">
            <AlertCircle className="w-10 h-10 text-destructive mx-auto mb-4" />
            <p className="font-medium">Transcription failed</p>
            <p className="text-sm text-muted-foreground mt-2 max-w-md mx-auto">
              {transcription.error || "An unknown error occurred. Please try again."}
            </p>
          </div>
        )}

        {transcription.status === "completed" && transcription.transcript && (
          <div className="rounded-xl border border-border bg-card">
            <div className="flex items-center justify-between gap-2 px-5 py-3 border-b border-border flex-wrap">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                  Transcript
                </span>
              </div>
              <div className="flex items-center gap-1">
                <Button size="sm" variant="ghost" onClick={handleCopy} data-testid="button-copy-inline">
                  <Copy className="w-3.5 h-3.5 mr-1.5" />
                  Copy
                </Button>
                <Button size="sm" variant="ghost" onClick={handleDownload} data-testid="button-download-inline">
                  <Download className="w-3.5 h-3.5 mr-1.5" />
                  Download
                </Button>
              </div>
            </div>
            <div className="px-5 py-5">
              <p className="text-sm leading-7 whitespace-pre-wrap" data-testid="text-transcript">
                {transcription.transcript}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
