import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/lib/queryClient";
import type { Transcription } from "@shared/schema";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import {
  Link2,
  FileText,
  Trash2,
  Copy,
  Download,
  Clock,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Sparkles,
  Video,
} from "lucide-react";

function StatusBadge({ status }: { status: string }) {
  switch (status) {
    case "completed":
      return (
        <Badge variant="default" className="bg-emerald-600 dark:bg-emerald-500 text-white">
          <CheckCircle2 className="w-3 h-3 mr-1" />
          Completed
        </Badge>
      );
    case "processing":
      return (
        <Badge variant="secondary">
          <Loader2 className="w-3 h-3 mr-1 animate-spin" />
          Processing
        </Badge>
      );
    case "downloading":
      return (
        <Badge variant="secondary">
          <Loader2 className="w-3 h-3 mr-1 animate-spin" />
          Fetching
        </Badge>
      );
    case "transcribing":
      return (
        <Badge variant="secondary">
          <Loader2 className="w-3 h-3 mr-1 animate-spin" />
          Transcribing
        </Badge>
      );
    case "failed":
      return (
        <Badge variant="destructive">
          <AlertCircle className="w-3 h-3 mr-1" />
          Failed
        </Badge>
      );
    default:
      return (
        <Badge variant="outline">
          <Clock className="w-3 h-3 mr-1" />
          Pending
        </Badge>
      );
  }
}

function TranscriptionCard({
  item,
  isSelected,
  onSelect,
  onDelete,
}: {
  item: Transcription;
  isSelected: boolean;
  onSelect: () => void;
  onDelete: () => void;
}) {
  return (
    <Card
      data-testid={`card-transcription-${item.id}`}
      className={`p-4 cursor-pointer transition-colors hover-elevate ${
        isSelected ? "ring-2 ring-primary" : ""
      }`}
      onClick={onSelect}
    >
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <div className="flex-1 min-w-0">
          <p className="font-medium truncate text-sm" data-testid={`text-title-${item.id}`}>
            {item.title || "Untitled Video"}
          </p>
          <p className="text-xs text-muted-foreground truncate mt-1" data-testid={`text-url-${item.id}`}>
            {item.url}
          </p>
        </div>
        <StatusBadge status={item.status} />
      </div>
      <div className="flex items-center justify-between gap-2 mt-3 flex-wrap">
        <span className="text-xs text-muted-foreground">
          {new Date(item.createdAt).toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          })}
        </span>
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
      </div>
    </Card>
  );
}

function TranscriptViewer({
  transcription,
}: {
  transcription: Transcription | null;
}) {
  const { toast } = useToast();

  if (!transcription) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-muted-foreground gap-4">
        <Video className="w-16 h-16 opacity-30" />
        <div className="text-center">
          <p className="text-lg font-medium">No transcription selected</p>
          <p className="text-sm mt-1">
            Paste a video link above to get started
          </p>
        </div>
      </div>
    );
  }

  if (transcription.status === "processing" || transcription.status === "downloading" || transcription.status === "transcribing") {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-4">
        <div className="relative">
          <Loader2 className="w-12 h-12 animate-spin text-primary" />
          <Sparkles className="w-5 h-5 text-primary absolute -top-1 -right-1" />
        </div>
        <div className="text-center">
          <p className="font-medium text-lg">
            {transcription.status === "downloading"
              ? "Fetching audio from URL..."
              : transcription.status === "transcribing"
              ? "Transcribing audio..."
              : "Processing..."}
          </p>
          <p className="text-sm text-muted-foreground mt-1">
            This may take a minute depending on the video length
          </p>
        </div>
      </div>
    );
  }

  if (transcription.status === "failed") {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-4 text-destructive">
        <AlertCircle className="w-12 h-12 opacity-60" />
        <div className="text-center">
          <p className="font-medium text-lg">Transcription failed</p>
          <p className="text-sm mt-1 max-w-md text-muted-foreground">
            {transcription.error || "An unknown error occurred. Please try again."}
          </p>
        </div>
      </div>
    );
  }

  const handleCopy = () => {
    if (transcription.transcript) {
      navigator.clipboard.writeText(transcription.transcript);
      toast({ title: "Copied to clipboard" });
    }
  };

  const handleDownload = () => {
    if (transcription.transcript) {
      const blob = new Blob([transcription.transcript], { type: "text/plain" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${transcription.title || "transcript"}.txt`;
      a.click();
      URL.revokeObjectURL(url);
    }
  };

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between gap-2 pb-4 border-b flex-wrap">
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold text-lg truncate" data-testid="text-viewer-title">
            {transcription.title || "Untitled Video"}
          </h2>
          <p className="text-xs text-muted-foreground truncate mt-0.5">
            {transcription.url}
          </p>
        </div>
        <div className="flex items-center gap-1">
          <Button size="icon" variant="ghost" onClick={handleCopy} data-testid="button-copy">
            <Copy className="w-4 h-4" />
          </Button>
          <Button size="icon" variant="ghost" onClick={handleDownload} data-testid="button-download">
            <Download className="w-4 h-4" />
          </Button>
        </div>
      </div>
      <ScrollArea className="flex-1 mt-4">
        <div className="prose prose-sm dark:prose-invert max-w-none">
          <p className="whitespace-pre-wrap leading-relaxed" data-testid="text-transcript">
            {transcription.transcript}
          </p>
        </div>
      </ScrollArea>
    </div>
  );
}

export default function Home() {
  const [url, setUrl] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const { toast } = useToast();

  const { data: transcriptions = [], isLoading } = useQuery<Transcription[]>({
    queryKey: ["/api/transcriptions"],
    refetchInterval: 3000,
  });

  const selectedTranscription =
    transcriptions.find((t) => t.id === selectedId) || null;

  const submitMutation = useMutation({
    mutationFn: async (videoUrl: string) => {
      const res = await apiRequest("POST", "/api/transcriptions", { url: videoUrl });
      return res.json();
    },
    onSuccess: (data: Transcription) => {
      setUrl("");
      setSelectedId(data.id);
      queryClient.invalidateQueries({ queryKey: ["/api/transcriptions"] });
      toast({ title: "Transcription started" });
    },
    onError: (err: Error) => {
      toast({ title: "Failed to start transcription", description: err.message, variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/transcriptions/${id}`);
    },
    onSuccess: (_data, id) => {
      if (selectedId === id) setSelectedId(null);
      queryClient.invalidateQueries({ queryKey: ["/api/transcriptions"] });
      toast({ title: "Transcription deleted" });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    submitMutation.mutate(url.trim());
  };

  return (
    <div className="flex flex-col h-screen bg-background">
      <header className="border-b px-6 py-4">
        <div className="max-w-7xl mx-auto flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-md bg-primary flex items-center justify-center">
              <FileText className="w-5 h-5 text-primary-foreground" />
            </div>
            <h1 className="text-xl font-bold">Transcribely</h1>
          </div>
          <span className="text-sm text-muted-foreground hidden sm:block">
            Transcribe any video from a link
          </span>
        </div>
      </header>

      <div className="border-b px-6 py-4">
        <form
          onSubmit={handleSubmit}
          className="max-w-7xl mx-auto flex items-center gap-3 flex-wrap"
          data-testid="form-submit-url"
        >
          <div className="relative flex-1">
            <Link2 className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input
              data-testid="input-video-url"
              type="url"
              placeholder="Paste a video link (YouTube, Vimeo, etc.)"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              className="pl-10"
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
            ) : (
              <Sparkles className="w-4 h-4 mr-2" />
            )}
            Transcribe
          </Button>
        </form>
      </div>

      <div className="flex-1 flex overflow-hidden max-w-7xl mx-auto w-full">
        <div className="w-80 border-r flex flex-col shrink-0">
          <div className="px-4 py-3 border-b">
            <h2 className="font-semibold text-sm text-muted-foreground uppercase tracking-wide">
              History
            </h2>
          </div>
          <ScrollArea className="flex-1">
            <div className="p-3 flex flex-col gap-2">
              {isLoading ? (
                Array.from({ length: 3 }).map((_, i) => (
                  <Card key={i} className="p-4">
                    <Skeleton className="h-4 w-3/4 mb-2" />
                    <Skeleton className="h-3 w-full mb-3" />
                    <Skeleton className="h-5 w-20" />
                  </Card>
                ))
              ) : transcriptions.length === 0 ? (
                <div className="text-center py-12 text-muted-foreground">
                  <Video className="w-10 h-10 mx-auto mb-3 opacity-30" />
                  <p className="text-sm">No transcriptions yet</p>
                  <p className="text-xs mt-1">Paste a URL above to begin</p>
                </div>
              ) : (
                transcriptions.map((item) => (
                  <TranscriptionCard
                    key={item.id}
                    item={item}
                    isSelected={selectedId === item.id}
                    onSelect={() => setSelectedId(item.id)}
                    onDelete={() => deleteMutation.mutate(item.id)}
                  />
                ))
              )}
            </div>
          </ScrollArea>
        </div>

        <div className="flex-1 p-6 overflow-hidden">
          <TranscriptViewer transcription={selectedTranscription} />
        </div>
      </div>
    </div>
  );
}
