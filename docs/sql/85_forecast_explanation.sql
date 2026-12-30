-- The facts behind each price forecast: today's price, the advice, how past forecasts of this size turned out, and the
-- reasons with their effect in percent. Written by backend/ml/forecasting/daily_forecast.py, read by the app and the agent.
-- Additive and nullable. Apply before deploying the agent that reads it and before publishing v6 forecasts.
alter table public.forecast_predictions add column if not exists explanation jsonb;
comment on column public.forecast_predictions.explanation is
  '{today, change, advice: sell|wait|none, rose, fell, cases, error, reasons: [{code, effect, value?, days?, place?}]}. Explains the model, not the cause of a price.';
