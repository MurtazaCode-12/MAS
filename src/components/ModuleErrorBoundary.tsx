'use client';

import React from 'react';
import { AlertTriangle, RotateCw } from 'lucide-react';
import { formatUserError } from '@/lib/format-user-error';

interface ModuleErrorBoundaryProps {
  moduleName: string;
  children: React.ReactNode;
  onReset?: () => void;
}

interface ModuleErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ModuleErrorBoundary extends React.Component<
  ModuleErrorBoundaryProps,
  ModuleErrorBoundaryState
> {
  constructor(props: ModuleErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
    };
  }

  static getDerivedStateFromError(error: Error): ModuleErrorBoundaryState {
    const formatted = formatUserError(error);
    return {
      hasError: true,
      errorMessage: formatted.message || 'An unexpected rendering error occurred.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(`[MAS ModuleErrorBoundary:${this.props.moduleName}]`, error, info.componentStack);
  }

  handleReloadModule = () => {
    this.setState({ hasError: false, errorMessage: '' });
    if (this.props.onReset) {
      this.props.onReset();
    }
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex-1 flex items-center justify-center p-6 bg-[#F8FAFC]">
          <div className="max-w-md w-full bg-white border border-[#E2E8F0] rounded-[6px] p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="h-10 w-10 rounded-[6px] bg-[#FEF2F2] border border-red-200 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5 text-[#B91C1C]" />
              </div>
              <div className="min-w-0">
                <h2 className="text-[15px] font-semibold text-[#0F172A]">
                  {this.props.moduleName} encountered an error
                </h2>
                <p className="text-xs text-[#475569] mt-1">
                  This module has been isolated so the rest of MAS stays operational.
                </p>
              </div>
            </div>

            <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-[6px] p-3 text-xs font-mono text-[#B91C1C] break-words">
              {this.state.errorMessage}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={this.handleReloadModule}
                className="min-h-[40px] px-4 bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[6px] font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <RotateCw className="w-3.5 h-3.5" />
                <span>Reload Module</span>
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ModuleErrorBoundary;
