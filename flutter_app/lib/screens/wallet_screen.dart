import 'package:flutter/material.dart';
import '../theme/app_theme.dart';
import '../services/api_service.dart';
import '../app_variant.dart';

class WalletScreen extends StatefulWidget {
  const WalletScreen({super.key});

  @override
  State<WalletScreen> createState() => _WalletScreenState();
}

class _WalletScreenState extends State<WalletScreen> {
  Map<String, dynamic>? _wallet;
  List<Map<String, dynamic>> _plans = [];
  bool _loading = true;
  String? _walletError;
  String? _plansError;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _walletError = null;
      _plansError = null;
    });

    try {
      final plans = await ApiService.get('/api/billing/plans') as List;
      if (!mounted) return;
      // Personal plans in NeuraTalk, business plans in NeuraTalk Business
      // (the list has both; personal users were shown business plans).
      final wanted = isBusinessApp ? 'b2b' : 'b2c';
      setState(() => _plans = plans
          .cast<Map<String, dynamic>>()
          .where((p) => (p['type'] ?? p['planType'] ?? wanted) == wanted)
          .toList());
    } catch (e) {
      if (!mounted) return;
      setState(() => _plansError = _friendlyError(e));
    }

    try {
      final w = await ApiService.get('/api/billing/wallet') as Map<String, dynamic>;
      if (!mounted) return;
      setState(() => _wallet = w);
    } catch (e) {
      if (!mounted) return;
      setState(() => _walletError = _friendlyError(e));
    }

    if (!mounted) return;
    setState(() => _loading = false);
  }

  String _friendlyError(Object e) {
    if (e is ApiException) {
      if (e.statusCode == 401 || e.statusCode == 403) {
        return "You don't have permission to view this. Try logging in again.";
      }
      return e.message;
    }
    return 'Could not reach the server. Check your connection and try again.';
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: const Text('Subscription')),
      body: _loading
          ? Center(child: CircularProgressIndicator(color: AppColors.cyan))
          : RefreshIndicator(
              onRefresh: _load,
              color: AppColors.cyan,
              child: SingleChildScrollView(
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    _walletCard(),
                    const SizedBox(height: 24),
                    Text('Plans', style: TextStyle(color: AppColors.ink, fontSize: 18, fontWeight: FontWeight.w600)),
                    const SizedBox(height: 12),
                    if (_plansError != null)
                      _errorCard(_plansError!, _load)
                    else if (_plans.isEmpty)
                      const _EmptyState(message: 'No plans available right now.')
                    else
                      ..._plans.map((p) => _PlanCard(plan: p)),
                  ],
                ),
              ),
            ),
    );
  }

  Widget _errorCard(String message, VoidCallback onRetry) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: AppColors.red.withValues(alpha: 0.4)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(Icons.error_outline, color: AppColors.red, size: 20),
              const SizedBox(width: 8),
              Expanded(child: Text(message, style: TextStyle(color: AppColors.textSecondary, fontSize: 13))),
            ],
          ),
          const SizedBox(height: 12),
          OutlinedButton(
            onPressed: onRetry,
            style: OutlinedButton.styleFrom(
              side: BorderSide(color: AppColors.cyan),
              foregroundColor: AppColors.cyan,
            ),
            child: const Text('Retry'),
          ),
        ],
      ),
    );
  }

  Widget _walletCard() {
    if (_walletError != null) {
      return _errorCard(_walletError!, _load);
    }

    final balance = _wallet?['balancePaise'] != null ? (_wallet!['balancePaise'] as num) / 100 : 0.0;
    // Server sends minutesRemaining (server/billing-routes.ts); remainingMinutes was never set.
    final minutes = _wallet?['minutesRemaining'] ?? _wallet?['remainingMinutes'] ?? 0;
    final planName = (_wallet?['subscription'] as Map<String, dynamic>?)?['planName']?.toString();
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(24),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(planName ?? 'No active plan', style: TextStyle(color: AppColors.textSecondary, fontSize: 14, fontWeight: FontWeight.w500)),
          const SizedBox(height: 6),
          FittedBox(
            fit: BoxFit.scaleDown,
            alignment: Alignment.centerLeft,
            child: Text('$minutes AI minutes left', maxLines: 1, style: TextStyle(color: AppColors.ink, fontSize: 28, fontWeight: FontWeight.w600)),
          ),
          const SizedBox(height: 6),
          Text('For translated calls and chats. Calls and chats without translation are free.',
              style: TextStyle(color: AppColors.textSecondary, fontSize: 14, height: 1.4)),
          if (balance > 0) ...[
            const SizedBox(height: 4),
            Text('Wallet balance ₹${balance.toStringAsFixed(2)}', style: TextStyle(color: AppColors.ink, fontSize: 14)),
          ],
        ],
      ),
    );
  }
}

class _EmptyState extends StatelessWidget {
  final String message;
  const _EmptyState({required this.message});

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(24),
      alignment: Alignment.center,
      child: Text(message, style: TextStyle(color: AppColors.textMuted, fontSize: 13)),
    );
  }
}

class _PlanCard extends StatelessWidget {
  final Map<String, dynamic> plan;
  const _PlanCard({required this.plan});

  @override
  Widget build(BuildContext context) {
    final name = plan['displayName'] ?? plan['name'] ?? 'Plan';
    // The server builds these from the plan's real numbers ("2,000 translated call minutes · 90 days",
    // "/3 months"); older servers only send the raw count.
    final price = '${plan['priceFormatted'] ?? '₹0'}${plan['periodSuffix'] ?? ''}';
    final minutes = plan['callMinutesIncluded'] ?? 0;
    final minutesLabel = (plan['minutesLabel'] as String?) ?? (minutes is num && minutes >= 99999 ? 'Minutes agreed with our team' : '$minutes minutes included');
    final features = (plan['featureHighlights'] as List?)?.cast<String>() ?? [];
    // The free plan is given once at sign-up; it can't be bought.
    final isFree = plan['priceFormatted'] == 'Free' || plan['tierLabel'] == 'trial';

    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Flexible(child: Text(name, style: TextStyle(color: AppColors.ink, fontSize: 16, fontWeight: FontWeight.w600))),
              const SizedBox(width: 12),
              Flexible(child: Text(price, textAlign: TextAlign.end, style: TextStyle(color: AppColors.cyan, fontSize: 18, fontWeight: FontWeight.w600))),
            ],
          ),
          const SizedBox(height: 4),
          Text(minutesLabel, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
          if (features.isNotEmpty) ...[
            const SizedBox(height: 12),
            ...features.take(5).map((f) => Padding(
              padding: const EdgeInsets.only(bottom: 4),
              child: Row(children: [
                Icon(Icons.check_circle_outline, color: AppColors.cyan, size: 14),
                const SizedBox(width: 8),
                Expanded(child: Text(f, style: TextStyle(color: AppColors.textSecondary, fontSize: 12))),
              ]),
            )),
          ],
          if (isFree && ![minutesLabel, ...features].any((f) => f.toLowerCase().contains('new account'))) ...[
            const SizedBox(height: 12),
            Text('Given once to every new account', style: TextStyle(color: AppColors.textMuted, fontSize: 12, fontWeight: FontWeight.w600)),
          ],
        ],
      ),
    );
  }
}
