import 'package:flutter/material.dart';
import '../theme/app_theme.dart';
import '../widgets/assistant_chat_card.dart';
import 'chat_screen.dart';
import 'face_to_face_screen.dart';
import 'language_preferences_screen.dart';
import 'transcript_history_screen.dart';
import 'translation_settings_screen.dart';
import 'voice_clone_screen.dart';

/// The "AI" tab: everything NeuraTalk's AI does, in one place. Every tile
/// opens a screen that already talks to the server -- nothing here is a
/// placeholder.
class AiHubScreen extends StatefulWidget {
  const AiHubScreen({super.key});

  @override
  State<AiHubScreen> createState() => _AiHubScreenState();
}

class _AiHubScreenState extends State<AiHubScreen> {
  final _assistantCard = GlobalKey<AssistantChatCardState>();

  void _open(Widget screen) => Navigator.push(context, MaterialPageRoute(builder: (_) => screen));

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: const Text('Neura AI')),
      body: RefreshIndicator(
        color: AppColors.cyan,
        onRefresh: () => _assistantCard.currentState?.reload() ?? Future.value(),
        child: ListView(
          padding: const EdgeInsets.fromLTRB(0, 4, 0, 32),
          children: [
            _askCard(),
            const SizedBox(height: 8),
            _section('Translate'),
            _tile(Icons.translate, 'Live Translation', 'Chats and calls in your language. Original always kept.',
                () => _open(const TranslationSettingsScreen()), key: 'ai-live-translation'),
            _tile(Icons.record_voice_over_outlined, 'Talk in person', 'One phone, two languages, face to face.',
                () => _open(const FaceToFaceScreen()), key: 'ai-face-to-face'),
            _tile(Icons.language, 'My languages', 'What you read and speak.', () => _open(const LanguagePreferencesScreen()), key: 'ai-languages'),
            _section('Voice & calls'),
            _tile(Icons.graphic_eq, 'Your own voice', 'Translated calls in your voice, not a robot.', () => _open(const VoiceCloneScreen()), key: 'ai-own-voice'),
            _tile(Icons.description_outlined, 'Call transcripts', 'Read back what was said, in both languages.',
                () => _open(const TranscriptHistoryScreen()), key: 'ai-transcripts'),
            _section('Assistant'),
            AssistantChatCard(key: _assistantCard),
          ],
        ),
      ),
    );
  }

  Widget _askCard() => Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 4),
        child: Material(
          color: Colors.transparent,
          child: Ink(
            decoration: BoxDecoration(
              gradient: AppColors.aiCardGradient,
              borderRadius: BorderRadius.circular(20),
              border: Border.all(color: AppColors.isDark ? AppColors.border : AppColors.lightBlue.withValues(alpha: 0.6)),
            ),
            child: InkWell(
              key: const Key('ai-ask'),
              borderRadius: BorderRadius.circular(20),
              onTap: () => _open(const ChatScreen()),
              child: Padding(
                padding: const EdgeInsets.all(18),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Row(children: [
                    Icon(Icons.auto_awesome, color: AppColors.cyan, size: 30),
                    const SizedBox(width: 12),
                    Expanded(child: Text('Ask Neura AI', style: TextStyle(color: AppColors.ink, fontSize: 20, fontWeight: FontWeight.w700))),
                  ]),
                  const SizedBox(height: 6),
                  Text('Translate, summarize, write a reply or explain a message.',
                      style: TextStyle(color: AppColors.textSecondary, fontSize: 14.5, height: 1.35)),
                  const SizedBox(height: 14),
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 13),
                    decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(28), border: Border.all(color: AppColors.border)),
                    child: Row(children: [
                      Expanded(child: Text('Ask anything…', style: TextStyle(color: AppColors.textMuted, fontSize: 15.5))),
                      Icon(Icons.arrow_forward, color: AppColors.cyan, size: 20),
                    ]),
                  ),
                ]),
              ),
            ),
          ),
        ),
      );

  Widget _section(String title) => Padding(
        padding: const EdgeInsets.fromLTRB(20, 18, 20, 6),
        child: Text(title.toUpperCase(),
            style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5, fontWeight: FontWeight.w700, letterSpacing: 0.8)),
      );

  Widget _tile(IconData icon, String title, String subtitle, VoidCallback onTap, {required String key}) => ListTile(
        key: Key(key),
        contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 2),
        leading: Container(
          width: 44,
          height: 44,
          decoration: BoxDecoration(color: AppColors.blueTint, borderRadius: BorderRadius.circular(13)),
          child: Icon(icon, color: AppColors.cyan, size: 23),
        ),
        title: Text(title, style: TextStyle(color: AppColors.ink, fontSize: 16, fontWeight: FontWeight.w600)),
        subtitle: Text(subtitle, style: TextStyle(color: AppColors.textSecondary, fontSize: 13.5)),
        trailing: Icon(Icons.chevron_right, color: AppColors.textMuted),
        onTap: onTap,
      );
}
