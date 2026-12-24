"use client";

import { Component, type ReactNode } from "react";
import { communityContentText } from "@/lib/community-mentions";

type BoundaryProps = {
  value: string;
  fallback: (text: string) => ReactNode;
  children: ReactNode;
};

class Boundary extends Component<BoundaryProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return this.props.fallback(communityContentText(this.props.value));
  }
}

/**
 * Shows one post, comment or message as plain text when its rich text can't be
 * drawn, so it never takes the rest of the page with it.
 */
export function CommunityContentBoundary(props: BoundaryProps) {
  // Edited content gets another try.
  return <Boundary key={props.value} {...props} />;
}
